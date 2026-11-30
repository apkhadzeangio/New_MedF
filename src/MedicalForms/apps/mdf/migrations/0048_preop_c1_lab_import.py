import django.db.models.deletion
import django.utils.timezone
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('mdf', '0047_procedure_followup_closed'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name='preoppatient',
            name='c1_patient_key',
            field=models.CharField(blank=True, default='', max_length=36, verbose_name='1C პაციენტის გასაღები'),
        ),
        migrations.CreateModel(
            name='PreopLabImport',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('c1_patient_key', models.CharField(blank=True, default='', max_length=36, verbose_name='1C პაციენტის გასაღები')),
                ('fields_imported', models.JSONField(blank=True, default=dict, verbose_name='შევსებული ველები')),
                ('labs_date', models.DateField(blank=True, null=True, verbose_name='ანალიზების თარიღი')),
                ('imported_at', models.DateTimeField(db_index=True, default=django.utils.timezone.now, verbose_name='იმპორტის დრო')),
                ('imported_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to=settings.AUTH_USER_MODEL)),
                ('patient', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='c1_lab_imports', to='mdf.preoppatient')),
            ],
            options={
                'verbose_name': '1C ანალიზების იმპორტი',
                'verbose_name_plural': '1C ანალიზების იმპორტები',
                'db_table': 'preop_lab_imports',
                'ordering': ('-imported_at', '-id'),
            },
        ),
    ]
