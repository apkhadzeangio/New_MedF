"""Check the 1C OData names used in this code against a 1C $metadata file.

    python manage.py c1_check_metadata /path/to/metadata.xml

Finds three kinds of mistakes before they reach the site:
  * an entity (Catalog_/Document_/InformationRegister_ …) that does not exist in 1C;
  * a field in a $select / $filter / $orderby that the queried entity does not have;
  * a name lookup (fetch_names_by_keys) that resolves a reference field in the wrong catalog
    (e.g. Пациент_Key looked up in Catalog_Номенклатура instead of Catalog_Картотека).

The metadata file describes the hospital's 1C database: keep it outside this (public) repository.
Exit status 1 when something is wrong, so it can run in CI or before a push.
"""
import ast
import re
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

APP_DIR = Path(__file__).resolve().parents[2]
_PREFIX = (r'(?:Catalog|Document|InformationRegister|AccumulationRegister|ChartOfCharacteristicTypes|Constant'
           r'|DocumentJournal|ExchangePlan|Task|BusinessProcess)_')
_ENTITY = re.compile('(' + _PREFIX + r'[0-9A-Za-zА-Яа-яЁё_]+)')
_WORD = re.compile(r'[A-Za-zА-Яа-яЁё_][0-9A-Za-zА-Яа-яЁё_/]*')
_ODATA_WORDS = {'and', 'or', 'not', 'eq', 'ne', 'gt', 'ge', 'lt', 'le', 'guid', 'datetime', 'true', 'false',
                'null', 'substringof', 'startswith', 'endswith', 'tolower', 'toupper', 'asc', 'desc', 'cast',
                'isof', 'year', 'month', 'day', 'like', 'in'}


def read_metadata(text):
    """{entity type: set(fields)}, {entity set: entity type}, {reference field: set(target types)}."""
    types = {}
    for _kind, name, body in re.findall(r'<(EntityType|ComplexType) Name="([^"]+)"(.*?)</\1>', text, re.S):
        types[name] = (set(re.findall(r'<Property Name="([^"]+)"', body))
                       | set(re.findall(r'<NavigationProperty Name="([^"]+)"', body)))
    sets = dict(re.findall(r'<EntitySet Name="([^"]+)" EntityType="[^".]+\.([^"]+)"', text))
    targets = {}
    for name, body in re.findall(r'<Association Name="([^"]+)">(.*?)</Association>', text, re.S):
        ends = re.findall(r'Type="[^".]+\.([^"]+)"', body)
        if len(ends) == 2:
            targets.setdefault(name.rsplit('_', 1)[1], set()).add(ends[1])
    return types, sets, targets


def _text(node):
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        return ''.join(v.value if isinstance(v, ast.Constant) else ' ' for v in node.values)
    return None


def _query_fields(key, value):
    if key == '$select':
        return [t.strip().split('/')[0] for t in value.split(',') if t.strip()]
    value = re.sub(r"'[^']*'", ' ', value)
    return [t.split('/')[0] for t in _WORD.findall(value) if t.lower() not in _ODATA_WORDS]


def check_source(path, source, types, sets, targets):
    """Problems found in one Python file, as (line, message)."""
    problems = []
    tree = ast.parse(source)

    def fields_of(entity):
        return types.get(sets.get(entity, entity))

    for node in ast.walk(tree):
        text = _text(node)
        if text:
            for match in _ENTITY.finditer(text):
                name = match.group(1)
                if name not in sets and name not in types:
                    problems.append((node.lineno, f'{name}: 1C-ში ასეთი ობიექტი არ არის'))
        if not (isinstance(node, ast.Call) and node.args):
            continue
        first = _text(node.args[0])
        if not first:
            continue
        match = _ENTITY.match(first.split('(')[0].split('/')[0])
        known = fields_of(match.group(1)) if match else None
        if known is None:
            continue
        entity = match.group(1)
        if getattr(node.func, 'attr', '') == 'fetch_names_by_keys' and len(node.args) > 1:
            problems += _check_lookup(source, tree, node, entity, targets)
        query = next((a for a in node.args[1:] if isinstance(a, ast.Dict)), None)
        if query is None:
            continue
        for key_node, value_node in zip(query.keys, query.values, strict=True):
            key, value = (_text(key_node) if key_node else None), _text(value_node)
            if key in ('$select', '$filter', '$orderby') and value:
                for field in _query_fields(key, value):
                    if field.strip() and field not in known:
                        problems.append((node.lineno, f'{entity}: ველი {field} არ არსებობს ({key})'))
    return problems


def _check_lookup(source, tree, call, catalog, targets):
    """fetch_names_by_keys(catalog, keys): is it the catalog the *_Key field really points to?"""
    keys = call.args[1]
    expr = ast.get_source_segment(source, keys) or ''
    if isinstance(keys, ast.Name):
        func = next((f for f in ast.walk(tree) if isinstance(f, (ast.FunctionDef, ast.AsyncFunctionDef))
                     and f.lineno <= call.lineno <= (f.end_lineno or f.lineno)), tree)
        expr = ' '.join(ast.get_source_segment(source, a.value) or '' for a in ast.walk(func)
                        if isinstance(a, ast.Assign) and len(a.targets) == 1
                        and isinstance(a.targets[0], ast.Name) and a.targets[0].id == keys.id)
    out = []
    for field in set(re.findall(r"'([^'\s]+)_Key'", expr)):
        expected = targets.get(field)
        if expected and catalog not in expected:
            out.append((call.lineno, f'{field}_Key ეძებს {catalog}-ში, უნდა იყოს: {" / ".join(sorted(expected))}'))
    return out


def check_tree(root, metadata_text):
    types, sets, targets = read_metadata(metadata_text)
    if not sets:
        raise CommandError('ფაილში 1C-ის EntitySet-ები ვერ მოიძებნა — ეს $metadata არ არის?')
    report = []
    for path in sorted(Path(root).rglob('*.py')):
        if {'tests', 'migrations'} & set(path.parts):
            continue
        source = path.read_text(encoding='utf-8')
        if not _ENTITY.search(source):
            continue
        for line, message in check_source(path, source, types, sets, targets):
            report.append(f'{path.relative_to(root)}:{line}  {message}')
    return sorted(set(report))


class Command(BaseCommand):
    help = 'Check the 1C OData entity / field / catalog names used in the code against a 1C $metadata file.'

    def add_arguments(self, parser):
        parser.add_argument('metadata', help='1C $metadata XML (keep it outside the repository)')

    def handle(self, *args, **options):
        try:
            text = Path(options['metadata']).read_text(encoding='utf-8', errors='replace')
        except OSError as exc:
            raise CommandError(f'ფაილი ვერ წავიკითხე: {exc}') from exc
        report = check_tree(APP_DIR, text)
        for line in report:
            self.stdout.write(line)
        if report:
            raise CommandError(f'{len(report)} შეუსაბამობა 1C-ის metadata-სთან.')
        self.stdout.write(self.style.SUCCESS('ყველა 1C ობიექტი, ველი და კატალოგი metadata-ს ემთხვევა.'))
