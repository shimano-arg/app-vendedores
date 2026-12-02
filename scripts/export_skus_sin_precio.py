"""
export_skus_sin_precio.py - Genera un XLSX con los SKUs que estan en el catalogo
(product_catalog chunks) pero NO tienen precio cargado en app_config/price_list.

Para cada SKU huerfano:
  - desc/fam/sub/cat (del chunk Firestore).
  - stock bool + qty (del stock_snapshot).
  - Login a SAP + GET /Items('<sku>') para traer Frozen/Valid/GroupCode + lista
    completa de ItemPrices (asi el equipo SAP sabe si el precio existe en otra
    lista distinta de #12 PESCA).
  - Clasificacion heuristica: "falta_cargar_lista_12" / "precio_en_otra_lista" /
    "frozen" / "valid_false" / "sin_precio_ninguna_lista".

Salida:
  Un XLSX en el path recibido via arg o env OUT_PATH (default
  ./skus_sin_precio_<YYYYMMDD>.xlsx). Imprime tambien en stdout el resumen.

Env vars (identicas a diagnose_sku_prices):
  FIREBASE_SERVICE_ACCOUNT
  SAP_SL_PASSWORD
Opcional:
  SL_CA_BUNDLE
  OUT_PATH

Exit:
  0 OK
  2 env/creds mal
  3 SAP login fallo
"""
import base64
import json
import os
import sys
from datetime import datetime, timezone

import requests

try:
    import firebase_admin
    from firebase_admin import credentials, firestore
except ImportError:
    print('[ERROR] firebase-admin no instalado', file=sys.stderr)
    sys.exit(2)

try:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.utils import get_column_letter
except ImportError:
    print('[ERROR] openpyxl no instalado', file=sys.stderr)
    sys.exit(2)


PESCA_PRICE_LIST_NUM = 12


def now_iso():
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def log(msg):
    print(f'[{now_iso()}] {msg}', flush=True)


def parse_sa_json():
    sa_json = os.environ.get('FIREBASE_SERVICE_ACCOUNT', '').strip()
    if not sa_json:
        log('[FATAL] FIREBASE_SERVICE_ACCOUNT vacia')
        sys.exit(2)
    if not sa_json.startswith('{'):
        try:
            sa_json = base64.b64decode(sa_json).decode('utf-8')
        except Exception:
            pass
    return json.loads(sa_json)


def init_firestore(sa_data):
    cred = credentials.Certificate(sa_data)
    firebase_admin.initialize_app(cred)
    return firestore.client()


def get_sl_config(db):
    snap = db.collection('app_config').document('sap_integration').get()
    sl = (snap.to_dict() or {}).get('serviceLayer') or {}
    password = os.environ.get('SAP_SL_PASSWORD') or sl.get('password') or ''
    if not password:
        log('[FATAL] SAP_SL_PASSWORD no disponible')
        sys.exit(2)
    return {
        'url': sl['url'].rstrip('/'),
        'companyDB': sl['companyDB'],
        'username': sl['username'],
        'password': password,
    }


def sl_login(cfg, session):
    r = session.post(
        f"{cfg['url']}/b1s/v1/Login",
        json={
            'CompanyDB': cfg['companyDB'],
            'UserName': cfg['username'],
            'Password': cfg['password'],
        },
        timeout=30,
    )
    if not r.ok:
        log(f'[FATAL] SL login HTTP {r.status_code} - {r.text[:200]}')
        sys.exit(3)
    log('[SL] login OK')


def fetch_price_lists_names(cfg, session):
    """Devuelve {no: name} para enriquecer el reporte."""
    r = session.get(
        f"{cfg['url']}/b1s/v1/PriceLists?$select=PriceListNo,PriceListName",
        timeout=30,
    )
    if not r.ok:
        return {}
    r.encoding = 'utf-8'
    out = {}
    for pl in r.json().get('value', []) or []:
        no = pl.get('PriceListNo')
        if no is not None:
            out[int(no)] = pl.get('PriceListName') or ''
    return out


def fetch_item_detail(cfg, session, sku):
    safe = sku.replace("'", "''")
    url = (
        f"{cfg['url']}/b1s/v1/Items('{safe}')"
        '?$select=ItemCode,ItemName,ItemsGroupCode,Frozen,Valid,ItemPrices'
    )
    r = session.get(url, timeout=30)
    if r.status_code == 404:
        return None
    if not r.ok:
        log(f'[WARN] {sku}: HTTP {r.status_code}')
        return None
    r.encoding = 'utf-8'
    return r.json()


def classify(sku_data, pl_names):
    """Devuelve (diagnostico, listas_con_precio_str) para el XLSX."""
    if sku_data is None:
        return 'NO_EXISTE_EN_SAP', ''
    frozen = sku_data.get('Frozen')
    valid = sku_data.get('Valid')
    prices = sku_data.get('ItemPrices') or []

    con_precio = []
    pesca_zero_or_null = False
    for ip in prices:
        no = ip.get('PriceList')
        price = ip.get('Price')
        cur = ip.get('Currency') or ''
        if no == PESCA_PRICE_LIST_NUM:
            if price is None or price == 0:
                pesca_zero_or_null = True
        if price is not None and price != 0:
            name = pl_names.get(no, f'#{no}')
            con_precio.append(f'#{no} {name}: {price} {cur}')

    listas_str = ' | '.join(con_precio) if con_precio else ''

    if valid == 'tNO':
        diag = 'VALID=NO (dado de baja en SAP)'
    elif frozen == 'tYES':
        diag = 'FROZEN=YES (congelado en SAP)'
    elif con_precio:
        diag = 'PRECIO EN OTRA LISTA (cargar en lista #12 PESCA)'
    elif pesca_zero_or_null:
        diag = 'LISTA 12 CON PRECIO 0/NULL (actualizar en SAP)'
    else:
        diag = 'SIN PRECIO EN NINGUNA LISTA (cargar en SAP)'
    return diag, listas_str


def main():
    sa = parse_sa_json()
    db = init_firestore(sa)

    log('Leyendo app_config/price_list...')
    pl_doc = db.collection('app_config').document('price_list').get()
    pl_data = pl_doc.to_dict() or {}
    prices_map = pl_data.get('prices') or {}
    log(f'price_list: {len(prices_map)} SKUs')

    log('Leyendo product_catalog chunks...')
    meta = (db.collection('app_config').document('product_catalog_meta').get().to_dict()) or {}
    total_chunks = int(meta.get('totalChunks') or 0)
    catalog = {}
    for i in range(total_chunks):
        ch = db.collection('product_catalog').document(f'chunk_{i}').get().to_dict() or {}
        for it in (ch.get('items') or []):
            code = it.get('code')
            if code:
                catalog[code] = {
                    'desc': it.get('desc') or '',
                    'fam': it.get('fam') or '',
                    'sub': it.get('sub') or '',
                    'cat': it.get('cat') or '',
                }
    log(f'catalog: {len(catalog)} SKUs')

    log('Leyendo app_config/stock_snapshot...')
    stock_doc = db.collection('app_config').document('stock_snapshot').get().to_dict() or {}
    stock_map = stock_doc.get('stock') or {}
    try:
        qty_map = json.loads(stock_doc.get('quantities') or '{}')
    except Exception:
        qty_map = {}

    # Diff
    orphans = sorted(set(catalog.keys()) - set(prices_map.keys()))
    log(f'SKUs sin precio en lista #12: {len(orphans)}')

    if not orphans:
        log('Nada que exportar.')
        return 0

    # SAP login + enrichment
    cfg = get_sl_config(db)
    session = requests.Session()
    ca_bundle = os.environ.get('SL_CA_BUNDLE', '').strip()
    if ca_bundle and os.path.exists(ca_bundle):
        session.verify = ca_bundle
    sl_login(cfg, session)
    pl_names = fetch_price_lists_names(cfg, session)
    log(f'PriceLists mapeadas: {len(pl_names)}')

    rows = []
    for i, sku in enumerate(orphans, 1):
        if i % 10 == 0 or i == len(orphans):
            log(f'  [{i}/{len(orphans)}] enriqueciendo desde SAP...')
        item = fetch_item_detail(cfg, session, sku)
        diag, listas_str = classify(item, pl_names)
        cat_info = catalog.get(sku, {})
        rows.append({
            'sku': sku,
            'nombre_sap': (item or {}).get('ItemName') or cat_info.get('desc') or '',
            'nombre_catalogo': cat_info.get('desc') or '',
            'group_code': (item or {}).get('ItemsGroupCode') or '',
            'frozen': (item or {}).get('Frozen') or '',
            'valid': (item or {}).get('Valid') or '',
            'fam': cat_info.get('fam') or '',
            'sub': cat_info.get('sub') or '',
            'cat': cat_info.get('cat') or '',
            'stock_bool': stock_map.get(sku, False),
            'qty': qty_map.get(sku, 0),
            'diag': diag,
            'listas_con_precio': listas_str,
        })

    try:
        session.post(f"{cfg['url']}/b1s/v1/Logout", timeout=15)
    except Exception:
        pass

    # Build XLSX
    out_path = os.environ.get('OUT_PATH')
    if not out_path and len(sys.argv) > 1:
        out_path = sys.argv[1]
    if not out_path:
        stamp = datetime.now().strftime('%Y%m%d')
        out_path = f'skus_sin_precio_{stamp}.xlsx'

    wb = Workbook()
    ws = wb.active
    ws.title = 'SKUs sin precio'

    headers = [
        'SKU',
        'Nombre (SAP)',
        'Nombre (catalogo app)',
        'GroupCode',
        'Frozen',
        'Valid',
        'Familia',
        'Subfamilia',
        'Categoria',
        'Tiene stock',
        'Cantidad',
        'Diagnostico',
        'Precios en otras listas',
    ]
    header_fill = PatternFill(start_color='1F4E78', end_color='1F4E78', fill_type='solid')
    header_font = Font(bold=True, color='FFFFFF')
    for col, h in enumerate(headers, 1):
        c = ws.cell(row=1, column=col, value=h)
        c.fill = header_fill
        c.font = header_font
        c.alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)

    diag_fills = {
        'NO_EXISTE_EN_SAP': PatternFill(start_color='FFC7CE', end_color='FFC7CE', fill_type='solid'),
        'VALID=NO (dado de baja en SAP)': PatternFill(start_color='D9D9D9', end_color='D9D9D9', fill_type='solid'),
        'FROZEN=YES (congelado en SAP)': PatternFill(start_color='FFEB9C', end_color='FFEB9C', fill_type='solid'),
        'PRECIO EN OTRA LISTA (cargar en lista #12 PESCA)': PatternFill(start_color='C6EFCE', end_color='C6EFCE', fill_type='solid'),
        'LISTA 12 CON PRECIO 0/NULL (actualizar en SAP)': PatternFill(start_color='FFEB9C', end_color='FFEB9C', fill_type='solid'),
        'SIN PRECIO EN NINGUNA LISTA (cargar en SAP)': PatternFill(start_color='FFC7CE', end_color='FFC7CE', fill_type='solid'),
    }

    for r_idx, row in enumerate(rows, 2):
        vals = [
            row['sku'], row['nombre_sap'], row['nombre_catalogo'], row['group_code'],
            row['frozen'], row['valid'], row['fam'], row['sub'], row['cat'],
            'SI' if row['stock_bool'] else 'NO', row['qty'],
            row['diag'], row['listas_con_precio'],
        ]
        for c_idx, v in enumerate(vals, 1):
            cell = ws.cell(row=r_idx, column=c_idx, value=v)
            if c_idx == 12:
                fill = diag_fills.get(row['diag'])
                if fill:
                    cell.fill = fill
                cell.font = Font(bold=True)

    widths = [16, 38, 38, 10, 9, 9, 18, 18, 18, 12, 10, 48, 48]
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = 'A2'
    ws.auto_filter.ref = ws.dimensions

    # Hoja resumen
    ws2 = wb.create_sheet('Resumen')
    diag_counts = {}
    for row in rows:
        diag_counts[row['diag']] = diag_counts.get(row['diag'], 0) + 1
    ws2.cell(row=1, column=1, value='Diagnostico').font = Font(bold=True)
    ws2.cell(row=1, column=2, value='Cantidad').font = Font(bold=True)
    for i, (diag, qty) in enumerate(sorted(diag_counts.items(), key=lambda x: -x[1]), 2):
        ws2.cell(row=i, column=1, value=diag)
        ws2.cell(row=i, column=2, value=qty)
    ws2.cell(row=i + 2, column=1, value='Total SKUs sin precio').font = Font(bold=True)
    ws2.cell(row=i + 2, column=2, value=len(rows)).font = Font(bold=True)
    ws2.cell(row=i + 3, column=1, value='SKUs en catalogo (ref)')
    ws2.cell(row=i + 3, column=2, value=len(catalog))
    ws2.cell(row=i + 4, column=1, value='SKUs con precio (ref)')
    ws2.cell(row=i + 4, column=2, value=len(prices_map))
    ws2.column_dimensions['A'].width = 48
    ws2.column_dimensions['B'].width = 12

    wb.save(out_path)
    log(f'Escrito: {out_path} ({len(rows)} filas)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
