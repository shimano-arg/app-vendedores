#!/usr/bin/env python
"""
Deploy puntual de v_rentabilidad_bike (sin tocar las demas vistas del archivo).
Arma el `CREATE OR REPLACE VIEW ... v_rentabilidad_bike` con el cuerpo de
`bigquery/views/v_rentabilidad_bike.sql` y lo ejecuta en BQ.

Uso: python bigquery/deploy_rentabilidad_bike.py
"""
import sys
from pathlib import Path

try:
    from google.cloud import bigquery
except ImportError:
    print('ERROR: pip install google-cloud-bigquery', file=sys.stderr)
    sys.exit(1)

PROJECT = 'app-vendedores-shimano'
LOCATION = 'southamerica-east1'
# Etapa 0 (21/12/2026): la vista se movio de views.sql a views/v_rentabilidad_bike.sql
# (solo el cuerpo). Ese archivo es igual a bigquery/etapa0/nueva/v_rentabilidad_bike.sql
# y un test lo exige.
SQL_FILE = Path(__file__).parent / 'views' / 'v_rentabilidad_bike.sql'
VIEW_NAME = 'v_rentabilidad_bike'


def extract_view_sql(file_path: Path, view_name: str) -> str:
    """Arma el CREATE OR REPLACE VIEW con el cuerpo guardado en file_path."""
    body = file_path.read_text(encoding='utf-8').rstrip().rstrip(';')
    return f'CREATE OR REPLACE VIEW `{PROJECT}.shimano_app.{view_name}` AS\n{body}'


def main():
    print(f'Proyecto: {PROJECT}')
    print(f'Vista:    {VIEW_NAME}')
    print(f'Archivo:  {SQL_FILE.name}')
    sql = extract_view_sql(SQL_FILE, VIEW_NAME)
    print(f'SQL extraido ({len(sql)} chars). Deploy a BQ...')
    client = bigquery.Client(project=PROJECT, location=LOCATION)
    job = client.query(sql)
    job.result()
    print(f'OK — vista {VIEW_NAME} desplegada.')
    # Mini sanity check: contar filas totales de la vista Sep 2026 Bike.
    q_check = f'''
    SELECT COUNT(*) AS n
    FROM `{PROJECT}.shimano_app.{VIEW_NAME}`
    WHERE doc_date BETWEEN DATE('2026-09-01') AND DATE('2026-09-30')
    '''
    r = list(client.query(q_check).result())[0]
    print(f'Sanity check: {r.n} lineas Sep 2026 Bike en la vista.')


if __name__ == '__main__':
    main()
