"""Etapa 1 de la normalización de BigQuery: baja de objetos sin uso real.

Las tablas se renombran con el prefijo _baja_. Las vistas, que BigQuery no deja
renombrar, se recrean con ese prefijo y se borra la original. Nada se borra en
forma definitiva: los _baja_ quedan hasta pasar un cierre de mes completo.

Uso (desde la raíz del repo):
  python bigquery/etapa1/baja.py revisar [--sap-clients]
      Solo lectura. Corre los controles y muestra qué haría. Es lo que se corre
      primero y lo único que se puede correr sin el OK de Mariano.
  python bigquery/etapa1/baja.py aplicar [--sap-clients] [--forzar-uso] [--solo ds.nombre ...]
      Corre los controles y, si pasan todos, aplica la baja objeto por objeto.
      Se detiene en el primer error. Una vista original se borra solo después de
      comprobar que su copia _baja_ existe y tiene la definición esperada.
  python bigquery/etapa1/baja.py volver [--sap-clients] [--solo ds.nombre ...]
      Vuelta atrás: renombra las tablas a su nombre original y recrea cada vista
      desde bigquery/etapa1/respaldo/ (definición de producción del 23/12/2026),
      comprueba que quedó igual al respaldo y recién después borra la copia _baja_.
      Las tablas se comparan contra su esquema guardado.

--sap-clients suma sap_clients_raw_raw_changelog y sap_clients_raw_raw_latest de
shimano_app. Solo se puede usar después de desinstalar la exportación de sap_clients
(ver bigquery/etapa1/README.md); el script lo comprueba antes de tocar nada.

Controles antes de aplicar, por objeto:
  1. Existe con el tipo esperado y no existe ya su nombre _baja_.
  2. Si es vista, su definición actual es igual al respaldo del repo.
  3. Ninguna otra vista de los tres datasets la lee.
  4. Si es tabla, no tiene datos en el búfer de streaming (BigQuery no deja renombrarla).
  5. Nadie la consultó desde FECHA_CONTROL en este proyecto ni en el proyecto con que
     factura Power BI (se excluyen consultas a INFORMATION_SCHEMA y las de este script).
     Si hay uso, no aplica salvo --forzar-uso.

Usa la CLI bq. El SQL viaja por la entrada estándar en UTF-8 (en Windows, si no, falla
con caracteres acentuados).
"""
import argparse
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

PROYECTO = 'app-vendedores-shimano'
UBICACION = 'southamerica-east1'
# Proyecto con que factura Power BI sus actualizaciones: sus consultas no aparecen
# en el historial de PROYECTO. Se lee de una variable para no fijarlo en el repo.
PROYECTO_PBI = os.environ.get('BQ_PROYECTO_PBI', '')
DATASETS = ('shimano_app', 'firestore_export', 'wa_agent')
PREFIJO = '_baja_'
FECHA_CONTROL = os.environ.get('BAJA_FECHA_CONTROL', '2026-12-23')
ETIQUETA = 'etapa1:baja'
RESPALDO = Path(__file__).resolve().parent / 'respaldo'

# (dataset, nombre, tipo, grupo). El orden importa solo dentro de cada tipo.
LISTA = [
    ('firestore_export', 'campaigns_raw_raw_changelog', 'TABLE', 'general'),
    ('firestore_export', 'client_applications_raw_raw_changelog', 'TABLE', 'general'),
    ('firestore_export', 'rendiciones_raw_raw_changelog', 'TABLE', 'general'),
    ('firestore_export', 'sap_clients_raw_raw_changelog', 'TABLE', 'general'),
    ('firestore_export', 'visits_raw_raw_changelog', 'TABLE', 'general'),
    ('firestore_export', 'campaigns_raw_raw_latest', 'VIEW', 'general'),
    ('firestore_export', 'client_applications_raw_raw_latest', 'VIEW', 'general'),
    ('firestore_export', 'rendiciones_raw_raw_latest', 'VIEW', 'general'),
    ('firestore_export', 'sap_clients_raw_raw_latest', 'VIEW', 'general'),
    ('firestore_export', 'visits_raw_raw_latest', 'VIEW', 'general'),
    ('wa_agent', 'master_clientes_sap', 'TABLE', 'general'),
    ('shimano_app', '_t_cliente_vendedor_map', 'TABLE', 'general'),
    ('shimano_app', '_tmp_paiva_sep2026', 'TABLE', 'general'),
    ('shimano_app', 'geo_departamentos_ref', 'TABLE', 'general'),
    ('shimano_app', 'v_bo_cumplimiento_cpst', 'VIEW', 'general'),
    ('shimano_app', 'v_bo_cumplimiento_funnel', 'VIEW', 'general'),
    ('shimano_app', 'v_bo_cumplimiento_pedidos', 'VIEW', 'general'),
    ('shimano_app', 'v_bo_cumplimiento_unidades', 'VIEW', 'general'),
    ('shimano_app', 'v_leads_contactos_mensual', 'VIEW', 'general'),
    ('shimano_app', 'v_client_master_perfil', 'VIEW', 'general'),
    ('shimano_app', 'v_deuda_por_vendedor', 'VIEW', 'general'),
    ('shimano_app', 'sap_clients_raw_raw_changelog', 'TABLE', 'sap_clients'),
    ('shimano_app', 'sap_clients_raw_raw_latest', 'VIEW', 'sap_clients'),
]


class Falla(Exception):
    pass


def bq(sql, *, dry_run=False, formato_json=True):
    """Corre SQL con la CLI bq, pasando el texto por stdin en UTF-8."""
    cmd = ['bq', f'--project_id={PROYECTO}', f'--location={UBICACION}', 'query',
           '--use_legacy_sql=false', '--quiet', f'--label={ETIQUETA}', '--max_rows=100000']
    if formato_json:
        cmd.append('--format=json')
    if dry_run:
        cmd.append('--dry_run')
    env = dict(os.environ, PYTHONIOENCODING='utf-8', PYTHONUTF8='1')
    p = subprocess.run(subprocess.list2cmdline(cmd), input=sql.encode('utf-8'),
                       capture_output=True, shell=True, env=env)
    out = p.stdout.decode('utf-8', 'replace')
    if p.returncode != 0:
        err = out + p.stderr.decode('utf-8', 'replace')
        err = '\n'.join(l for l in err.splitlines() if 'urllib3' not in l and 'warnings.warn' not in l)
        raise Falla(err.strip()[-1500:])
    if dry_run or not formato_json:
        return out
    i = out.find('[')
    return json.loads(out[i:]) if i >= 0 else []


def bq_show(ds, nombre):
    cmd = ['bq', f'--project_id={PROYECTO}', 'show', '--format=json', f'{PROYECTO}:{ds}.{nombre}']
    env = dict(os.environ, PYTHONIOENCODING='utf-8', PYTHONUTF8='1')
    p = subprocess.run(subprocess.list2cmdline(cmd), capture_output=True, shell=True, env=env)
    out = p.stdout.decode('utf-8', 'replace')
    return json.loads(out[out.find('{'):]) if p.returncode == 0 and '{' in out else None


def normalizar(sql):
    return re.sub(r'\s+', ' ', sql).strip().rstrip(';').strip()


def respaldo_vista(ds, nombre):
    """Devuelve (sentencia completa, cuerpo) del respaldo de una vista."""
    texto = (RESPALDO / f'{ds}.{nombre}.sql').read_text(encoding='utf-8')
    marca = f'CREATE OR REPLACE VIEW `{PROYECTO}.{ds}.{nombre}`'
    i = texto.index(marca)
    sentencia = texto[i:]
    cuerpo = sentencia[len(marca):].lstrip()
    assert cuerpo.startswith('AS'), f'respaldo mal formado: {ds}.{nombre}'
    return sentencia, cuerpo[2:]


def referencia(ds, nombre):
    """Regex que encuentra `proyecto.ds.nombre`, ds.nombre o `ds`.`nombre` en SQL."""
    return re.compile(r'(?<![\w.])`?(?:' + re.escape(PROYECTO) + r'`?\s*\.\s*`?)?' + re.escape(ds)
                      + r'`?\s*\.\s*`?' + re.escape(nombre) + r'`?(?![\w])', re.I)


def cuerpo_baja(ds, nombre, cuerpo, tablas_en_baja):
    """Cuerpo de la copia _baja_ de una vista: si lee una tabla que también se da de baja,
    pasa a leer la tabla _baja_, para que la copia siga consultable."""
    for tds, tnom in tablas_en_baja:
        cuerpo = referencia(tds, tnom).sub(f'`{PROYECTO}.{tds}.{PREFIJO}{tnom}`', cuerpo)
    return cuerpo


def cuerpo_vista(cuerpo):
    """Texto de la consulta tal como lo guarda BigQuery: sin el espacio inicial ni el ; final."""
    return cuerpo.strip().rstrip(';').rstrip()


# Las vistas se crean con la API (tables.insert) y no con DDL: CREATE VIEW descarta los
# comentarios que van antes del SELECT (las *_raw_raw_latest de la extensión empiezan así)
# y la vista no quedaría idéntica. La API guarda el texto tal cual.
def sentencias_aplicar(obj, tablas_en_baja):
    ds, nombre, tipo, _ = obj
    if tipo == 'TABLE':
        return f'ALTER TABLE `{PROYECTO}.{ds}.{nombre}` RENAME TO `{PREFIJO}{nombre}`;'
    _, cuerpo = respaldo_vista(ds, nombre)
    nuevo = cuerpo_vista(cuerpo_baja(ds, nombre, cuerpo, tablas_en_baja))
    desc = f'Baja etapa 1 de normalización. Original: {ds}.{nombre}. Volver: bigquery/etapa1/baja.py volver'
    crear = {'ds': ds, 'nombre': PREFIJO + nombre, 'query': nuevo, 'description': desc}
    return crear, (ds, PREFIJO + nombre, nuevo), f'DROP VIEW `{PROYECTO}.{ds}.{nombre}`;'


def sentencias_volver(obj):
    ds, nombre, tipo, _ = obj
    if tipo == 'TABLE':
        return f'ALTER TABLE `{PROYECTO}.{ds}.{PREFIJO}{nombre}` RENAME TO `{nombre}`;'
    _, cuerpo = respaldo_vista(ds, nombre)
    m = meta_vista(ds, nombre)
    crear = {'ds': ds, 'nombre': nombre, 'query': cuerpo_vista(cuerpo), 'description': m.get('description'),
             'friendlyName': m.get('friendlyName'), 'labels': m.get('labels'), 'schema': m.get('schema')}
    return crear, (ds, nombre, cuerpo_vista(cuerpo)), f'DROP VIEW `{PROYECTO}.{ds}.{PREFIJO}{nombre}`;'


def token():
    tok = subprocess.run('gcloud auth print-access-token', capture_output=True, shell=True)
    if tok.returncode:
        raise Falla('no se pudo obtener un token de gcloud')
    return tok.stdout.decode().strip()


def crear_vista(c):
    """Crea una vista con la API. Falla si ya existe (no reemplaza nada)."""
    cuerpo = {'tableReference': {'projectId': PROYECTO, 'datasetId': c['ds'], 'tableId': c['nombre']},
              'view': {'query': c['query'], 'useLegacySql': False}}
    for k in ('description', 'friendlyName', 'labels'):
        if c.get(k):
            cuerpo[k] = c[k]
    req = urllib.request.Request(
        f'https://bigquery.googleapis.com/bigquery/v2/projects/{PROYECTO}/datasets/{c["ds"]}/tables',
        data=json.dumps(cuerpo).encode('utf-8'), method='POST',
        headers={'Authorization': 'Bearer ' + token(), 'Content-Type': 'application/json; charset=utf-8'})
    try:
        urllib.request.urlopen(req, timeout=120).read()
        # Las descripciones de columnas de una vista solo se pueden poner después de crearla.
        if any(f.get('description') for f in c.get('schema') or []):
            req = urllib.request.Request(
                f'https://bigquery.googleapis.com/bigquery/v2/projects/{PROYECTO}/datasets/{c["ds"]}/tables/{c["nombre"]}',
                data=json.dumps({'schema': {'fields': c['schema']}}).encode('utf-8'), method='PATCH',
                headers={'Authorization': 'Bearer ' + token(), 'Content-Type': 'application/json; charset=utf-8'})
            urllib.request.urlopen(req, timeout=120).read()
    except urllib.error.HTTPError as e:
        raise Falla(f'no se pudo crear {c["ds"]}.{c["nombre"]}: {e.code} {e.read().decode("utf-8", "replace")[:500]}')


def meta_vista(ds, nombre):
    """Descripción, friendly_name y labels que tenía la vista original (respaldo/<ds>.<v>.meta.json)."""
    f = RESPALDO / f'{ds}.{nombre}.meta.json'
    return json.loads(f.read_text(encoding='utf-8-sig')) if f.exists() else {}


def opciones_vista(ds, nombre):
    m = meta_vista(ds, nombre)
    texto = lambda v: "'" + str(v).replace('\\', '\\\\').replace("'", "\\'") + "'"
    partes = []
    if m.get('friendlyName'):
        partes.append(f"friendly_name={texto(m['friendlyName'])}")
    if m.get('description'):
        partes.append(f"description={texto(m['description'])}")
    if m.get('labels'):
        partes.append('labels=[' + ', '.join(f'({texto(k)}, {texto(v)})' for k, v in m['labels'].items()) + ']')
    return ', '.join(partes)


def comprobar_meta(ds, nombre):
    m = meta_vista(ds, nombre)
    info = bq_show(ds, nombre) or {}
    for clave in ('friendlyName', 'description', 'labels'):
        if (m.get(clave) or None) != (info.get(clave) or None):
            raise Falla(f'{ds}.{nombre}: {clave} no quedó como en la original')
    if m.get('schema') and m['schema'] != info.get('schema', {}).get('fields'):
        raise Falla(f'{ds}.{nombre}: el esquema (columnas o sus descripciones) no quedó como en la original')


def definicion_actual(ds, nombre):
    filas = bq(f"SELECT view_definition FROM `{PROYECTO}.{ds}`.INFORMATION_SCHEMA.VIEWS "
               f"WHERE table_name = '{nombre}'")
    return filas[0]['view_definition'] if filas else None


def comprobar_vista(ds, nombre, esperado):
    actual = definicion_actual(ds, nombre)
    if actual is None:
        raise Falla(f'{ds}.{nombre} no quedó creada; no se borra nada')
    if normalizar(actual) != normalizar(esperado):
        raise Falla(f'{ds}.{nombre} quedó con otra definición; no se borra nada')
    if actual != esperado:
        raise Falla(f'{ds}.{nombre} quedó con espacios distintos a los esperados; no se borra nada')


def esquema(campos):
    return [{'name': c.get('name'), 'type': c.get('type'), 'mode': c.get('mode') or 'NULLABLE'}
            | ({'fields': esquema(c['fields'])} if c.get('fields') else {}) for c in campos]


def comprobar_tabla(ds, nombre_actual, nombre_respaldo):
    info = bq_show(ds, nombre_actual)
    if not info:
        raise Falla(f'{ds}.{nombre_actual} no existe después del renombre')
    guardado = json.loads((RESPALDO / f'{ds}.{nombre_respaldo}.schema.json').read_text(encoding='utf-8-sig'))
    if esquema(info['schema']['fields']) != esquema(guardado):
        raise Falla(f'{ds}.{nombre_actual}: el esquema no coincide con el respaldo')


def inventario():
    partes = [f"SELECT table_schema, table_name, table_type, view_definition "
              f"FROM `{PROYECTO}.{d}`.INFORMATION_SCHEMA.TABLES t "
              f"LEFT JOIN `{PROYECTO}.{d}`.INFORMATION_SCHEMA.VIEWS v USING (table_schema, table_name)"
              for d in DATASETS]
    filas = bq('\nUNION ALL\n'.join(partes))
    return {(f['table_schema'], f['table_name']): f for f in filas}


def uso_reciente(objs):
    """Consultas desde FECHA_CONTROL que nombran o leen cada objeto, en los dos proyectos."""
    valores = ','.join(f"STRUCT('{ds}' AS ds, '{n}' AS nm)" for ds, n, _, _ in objs)
    proyectos = [PROYECTO] + ([PROYECTO_PBI] if PROYECTO_PBI else [])
    hallado, sin_ver = {}, []
    for proy in proyectos:
        sql = f"""
WITH objs AS (SELECT * FROM UNNEST([{valores}])),
j AS (
  SELECT creation_time, user_email, LOWER(query) q, referenced_tables
  FROM `{proy}`.`region-{UBICACION}`.INFORMATION_SCHEMA.JOBS_BY_PROJECT
  WHERE creation_time >= TIMESTAMP('{FECHA_CONTROL}') AND job_type = 'QUERY'
    AND NOT EXISTS(SELECT 1 FROM UNNEST(labels) l WHERE l.key IN ('etapa1', 'goog-mcp-server'))
    AND NOT REGEXP_CONTAINS(LOWER(query), r'information_schema')),
m AS (
  SELECT o.ds, o.nm, j.creation_time, j.user_email,
    EXISTS(SELECT 1 FROM UNNEST(j.referenced_tables) r WHERE r.dataset_id = o.ds AND r.table_id = o.nm)
    OR REGEXP_CONTAINS(j.q, CONCAT(r'(^|[^a-z0-9_])', o.ds, r'`?\\s*\\.\\s*`?', o.nm, r'([^a-z0-9_]|$)'))
    OR (o.ds = 'shimano_app' AND REGEXP_CONTAINS(j.q, CONCAT(r'(^|[^a-z0-9_.`])`?', o.nm, r'([^a-z0-9_]|$)'))) AS usa
  FROM objs o CROSS JOIN j)
SELECT ds, nm, COUNT(*) n, MAX(creation_time) ultima, ANY_VALUE(user_email) cuenta
FROM m WHERE usa GROUP BY 1, 2"""
        try:
            for f in bq(sql):
                hallado.setdefault((f['ds'], f['nm']), []).append(
                    f"{f['n']} consultas, última {f['ultima']} ({proy == PROYECTO and 'proyecto' or 'Power BI'})")
        except Falla as e:
            sin_ver.append(f'{proy}: {str(e)[-200:]}')
    if not PROYECTO_PBI:
        sin_ver.append('BQ_PROYECTO_PBI no está definido: no se revisó el historial de Power BI')
    return hallado, sin_ver


def exportacion_sap_clients_activa():
    """True si hay una instancia ACTIVA de la extensión que exporta la colección sap_clients."""
    env = dict(os.environ, PYTHONIOENCODING='utf-8')
    tok = subprocess.run('gcloud auth print-access-token', capture_output=True, shell=True, env=env)
    if tok.returncode:
        raise Falla('no se pudo obtener un token de gcloud para revisar las extensiones')
    req = urllib.request.Request(
        f'https://firebaseextensions.googleapis.com/v1beta/projects/{PROYECTO}/instances?pageSize=100',
        headers={'Authorization': 'Bearer ' + tok.stdout.decode().strip(), 'x-goog-user-project': PROYECTO})
    data = json.loads(urllib.request.urlopen(req, timeout=60).read().decode('utf-8'))
    activas = [i['name'].split('/')[-1] for i in data.get('instances', [])
               if i.get('state') == 'ACTIVE' and i.get('config', {}).get('params', {}).get('COLLECTION_PATH') == 'sap_clients']
    return activas


def controles(objs, modo):
    inv = inventario()
    errores, avisos = [], []
    nombres = {(ds, n) for ds, n, _, _ in objs}
    for ds, n, tipo, _ in objs:
        actual = inv.get((ds, n))
        baja = inv.get((ds, PREFIJO + n))
        esperado = 'VIEW' if tipo == 'VIEW' else 'BASE TABLE'
        if modo == 'volver':
            # Reintentable: lo ya restaurado se saltea; una vista recreada que quedó con su
            # _baja_ (corte a mitad) solo necesita borrar la copia.
            if actual and not baja:
                avisos.append(f'YA RESTAURADO: {ds}.{n}')
            elif actual and baja and tipo == 'VIEW' and normalizar(actual['view_definition'] or '') == normalizar(respaldo_vista(ds, n)[1]):
                avisos.append(f'SOLO FALTA BORRAR {PREFIJO}{n}: {ds}.{n}')
            elif actual:
                errores.append(f'{ds}.{n}: existen el original y {PREFIJO}{n}; revisar a mano')
            elif not baja:
                errores.append(f'{ds}.{n}: no existe ni el original ni {PREFIJO}{n}')
            continue
        if not actual:
            errores.append(f'{ds}.{n}: no existe')
            continue
        if actual['table_type'] != esperado:
            errores.append(f"{ds}.{n}: es {actual['table_type']}, se esperaba {esperado}")
        if baja:
            errores.append(f'{ds}.{n}: ya existe {PREFIJO}{n}')
        if tipo == 'VIEW':
            _, cuerpo = respaldo_vista(ds, n)
            if normalizar(actual['view_definition'] or '') != normalizar(cuerpo):
                errores.append(f'{ds}.{n}: la definición de producción cambió desde el respaldo; revisar antes')
        else:
            info = bq_show(ds, n) or {}
            if info.get('streamingBuffer'):
                errores.append(f'{ds}.{n}: tiene datos en el búfer de streaming; alguien sigue escribiendo')
        for (vds, vn), v in inv.items():
            if v['table_type'] != 'VIEW' or (vds, vn) in nombres or vn.startswith(PREFIJO):
                continue
            if referencia(ds, n).search(v['view_definition'] or '') or (
                    ds == vds and re.search(r'(?<![\w.`])`?' + re.escape(n) + r'(?![\w])', v['view_definition'] or '')):
                errores.append(f'{ds}.{n}: la lee la vista {vds}.{vn}')
    if modo != 'volver':
        hallado, sin_ver = uso_reciente(objs)
        for (ds, n), detalle in hallado.items():
            avisos.append(f'USO desde {FECHA_CONTROL}: {ds}.{n}: ' + '; '.join(detalle))
        for s in sin_ver:
            avisos.append('SIN REVISAR: ' + s)
    return errores, avisos


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('modo', choices=['revisar', 'aplicar', 'volver'], nargs='?', default='revisar')
    ap.add_argument('--sap-clients', action='store_true')
    ap.add_argument('--forzar-uso', action='store_true')
    ap.add_argument('--solo', nargs='*', default=None, help='limitar a ds.nombre (aplicar y volver)')
    a = ap.parse_args()

    objs = [o for o in LISTA if o[3] == 'general' or a.sap_clients]
    if a.solo is not None:
        objs = [o for o in objs if f'{o[0]}.{o[1]}' in a.solo]
        if len(objs) != len(a.solo):
            sys.exit('algún --solo no está en la lista')
    if a.sap_clients and a.modo != 'volver':
        activas = exportacion_sap_clients_activa()
        if activas:
            sys.exit(f'La exportación de sap_clients sigue activa ({", ".join(activas)}). '
                     'Desinstalarla primero (README) o correr sin --sap-clients.')

    print(f'Modo: {a.modo}. Objetos: {len(objs)}.')
    errores, avisos = controles(objs, a.modo)
    for x in avisos:
        print('  AVISO', x)
    for x in errores:
        print('  ERROR', x)
    usos = [x for x in avisos if x.startswith(('USO', 'SIN REVISAR'))]
    if errores or (a.modo == 'aplicar' and usos and not a.forzar_uso):
        sys.exit('No se aplica nada: corregir lo de arriba (o --forzar-uso si el uso ya se revisó).')

    inv = inventario()
    tablas = [(ds, n) for ds, n, t, g in LISTA if t == 'TABLE' and (g == 'general' or a.sap_clients)
              and ((ds, n, t, g) in objs or (ds, PREFIJO + n) in inv)]
    if a.modo == 'volver':
        # Primero las tablas (las vistas originales las leen), después las vistas.
        orden = [o for o in objs if o[2] == 'TABLE'] + [o for o in objs if o[2] == 'VIEW']
        hechos = {x.split(': ', 1)[1] for x in avisos if x.startswith('YA RESTAURADO')}
        solo_borrar = {x.split(': ', 1)[1] for x in avisos if x.startswith('SOLO FALTA BORRAR')}
        orden = [o for o in orden if f'{o[0]}.{o[1]}' not in hechos]
        plan = [(o, sentencias_volver(o)) for o in orden]
    else:
        # Primero las tablas, así la copia _baja_ de cada vista ya puede leer la tabla _baja_.
        orden = [o for o in objs if o[2] == 'TABLE'] + [o for o in objs if o[2] == 'VIEW']
        plan = [(o, sentencias_aplicar(o, tablas)) for o in orden]

    for (ds, n, tipo, _), sql in plan:
        if a.modo == 'revisar':
            if tipo == 'VIEW':
                _, cuerpo = respaldo_vista(ds, n)
                bq(cuerpo.strip().rstrip(';'), dry_run=True)  # la definición respaldada compila hoy
            primera = sql if tipo == 'TABLE' else f"crear vista {sql[0]['ds']}.{sql[0]['nombre']} con la API; {sql[2]}"
            print(f'  plan {ds}.{n} ({tipo}):\n    ' + primera.splitlines()[0][:150])
            continue
        print(f'  {a.modo} {ds}.{n} ({tipo})...', flush=True)
        if tipo == 'TABLE':
            bq(sql, formato_json=False)
            comprobar_tabla(ds, n if a.modo == 'volver' else PREFIJO + n, n)
        else:
            crear, (cds, cnom, esperado), borrar = sql
            if f'{ds}.{n}' not in (solo_borrar if a.modo == 'volver' else ()):
                crear_vista(crear)
            comprobar_vista(cds, cnom, esperado)
            if a.modo == 'volver':
                comprobar_meta(ds, n)
            bq(borrar, formato_json=False)
        print('    ok')
    if a.modo != 'revisar':
        print('Listo.')
    elif usos:
        print('No se cambió nada. Hay avisos de uso o controles sin revisar: aplicar los bloquearía.')
    else:
        print('Controles en verde. No se cambió nada.')


if __name__ == '__main__':
    try:
        main()
    except Falla as e:
        sys.exit(f'Falló una consulta a BigQuery:\n{e}')
