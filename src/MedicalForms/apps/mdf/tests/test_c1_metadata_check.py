"""The 1C metadata checker catches unknown entities, unknown fields and wrong lookup catalogs."""
import tempfile
from pathlib import Path

from django.core.management import CommandError, call_command
from django.test import SimpleTestCase

from ..management.commands.c1_check_metadata import check_tree

META = '''<edmx:Edmx><edmx:DataServices><Schema Namespace="StandardODATA">
<EntityType Name="Catalog_Картотека"><Property Name="Ref_Key" Type="Edm.Guid"/><Property Name="Description" Type="Edm.String"/></EntityType>
<EntityType Name="Catalog_ОперативныеВмешательства"><Property Name="Ref_Key" Type="Edm.Guid"/><Property Name="Description" Type="Edm.String"/></EntityType>
<EntityType Name="InformationRegister_ЖурналОпераций"><Property Name="Period" Type="Edm.DateTime"/><Property Name="Пациент_Key" Type="Edm.Guid"/><Property Name="Операция_Key" Type="Edm.Guid"/></EntityType>
<Association Name="InformationRegister_ЖурналОпераций_Пациент"><End Role="Begin" Type="StandardODATA.InformationRegister_ЖурналОпераций"/><End Role="End" Type="StandardODATA.Catalog_Картотека"/></Association>
<Association Name="InformationRegister_ЖурналОпераций_Операция"><End Role="Begin" Type="StandardODATA.InformationRegister_ЖурналОпераций"/><End Role="End" Type="StandardODATA.Catalog_ОперативныеВмешательства"/></Association>
<EntityContainer Name="EnterpriseV8">
<EntitySet Name="Catalog_Картотека" EntityType="StandardODATA.Catalog_Картотека"/>
<EntitySet Name="Catalog_ОперативныеВмешательства" EntityType="StandardODATA.Catalog_ОперативныеВмешательства"/>
<EntitySet Name="InformationRegister_ЖурналОпераций" EntityType="StandardODATA.InformationRegister_ЖурналОпераций"/>
</EntityContainer></Schema></edmx:DataServices></edmx:Edmx>'''

GOOD = '''
def journal(client):
    rows = client.get_json('InformationRegister_ЖурналОпераций', {'$select': 'Period,Пациент_Key', '$filter': "Period ge datetime'2026-01-01T00:00:00'"})
    pat_keys = [r.get('Пациент_Key') for r in rows]
    return client.fetch_names_by_keys('Catalog_Картотека', pat_keys)
'''
BAD = '''
def journal(client):
    rows = client.get_json('InformationRegister_ЖурналОпераций', {'$select': 'Period,Хирург_Key'})
    op_keys = [r.get('Операция_Key') for r in rows]
    names = client.fetch_names_by_keys('Catalog_Картотека', op_keys)
    return names, client.fetch_names_by_keys('Catalog_Пациенты', [])
'''


class C1MetadataCheckTests(SimpleTestCase):

    def _run(self, code):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, 'svc.py').write_text(code, encoding='utf-8')
            return check_tree(tmp, META)

    def test_clean_code_passes(self):
        self.assertEqual(self._run(GOOD), [])

    def test_mistakes_are_reported(self):
        report = '\n'.join(self._run(BAD))
        self.assertIn('Catalog_Пациенты: 1C-ში ასეთი ობიექტი არ არის', report)
        self.assertIn('ველი Хирург_Key არ არსებობს', report)
        self.assertIn('Операция_Key ეძებს Catalog_Картотека-ში, უნდა იყოს: Catalog_ОперативныеВмешательства', report)

    def test_command_rejects_a_file_that_is_not_metadata(self):
        with tempfile.NamedTemporaryFile('w', suffix='.xml', delete=False, encoding='utf-8') as fh:
            fh.write('<html>not metadata</html>')
        with self.assertRaises(CommandError):
            call_command('c1_check_metadata', fh.name)
