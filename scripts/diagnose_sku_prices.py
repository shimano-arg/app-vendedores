"""
diagnose_sku_prices.py - Read-only diagnostico de precios por SKU en SAP SL.

Problema que diagnostica:
  La app muestra algunos SKUs como "(sin precio)" aunque SAP tenga precio
  cargado. El sync a Firestore (sync_sap_to_firestore.py) lee SOLO la lista
  #12 PESCA (ARS). Si el SKU no esta en esa lista o esta en Price=0/null,
  queda huerfano y el frontend muestra "(sin precio)".

Que hace:
  1. Login a SAP SL (reusando creds del mismo flujo que el sync).
  2. Trae el catalogo de PriceLists para mapear nro -> nombre + moneda
     (asi distinguimos ARS vs USD vs Bike vs Mayorista, etc.).
  3. Para cada SKU input, GET /Items('<sku>')?$select=...,ItemPrices
     y lista TODAS las listas con precio > 0 vs vacias.
  4. Imprime un reporte en stdout - sin escribir nada a Firestore ni SAP.

Script STANDALONE (no importa sync_sap_to_bigquery para evitar arrastrar
la dependencia google-cloud-bigquery que no se necesita para solo leer).

Env vars requeridas:
  FIREBASE_SERVICE_ACCOUNT   JSON del SA de Firebase (lectura app_config).
  SAP_SL_PASSWORD            Password del usuario SL (GH Secret).
Opcional:
  SL_CA_BUNDLE               Path al bundle PEM si el runner no confia en
                             el root del cert del SL.
  SKUS                       Lista comma-separated (fallback a argv).

Salida:
  Exit 0  OK (incluso si algun SKU no existe en SAP - se marca como "no encontrado")
  Exit 2  Env vars invalidas o Firestore inaccesible
  Exit 3  Login SL fallo
  Exit 4  Error inesperado trayendo PriceLists

Ejecucion:
  Local:
    FIREBASE_SERVICE_ACCOUNT=$(cat sa-key.json) \
    SAP_SL_PASSWORD=xxx \
    python scripts/diagnose_sku_prices.py GLF-26B1ue 1026B
  GH Actions:
    .github/workflows/diagnose-sku-prices.yml (workflow_dispatch)
"""
import base64
import json
import os
import sys
from datetime import datetime, timezone

import requests
from registro_publico import priv  # noqa: E402

try:
    import firebase_admin
    from firebase_admin import credentials, firestore
except ImportError:
    print('[ERROR] firebase-admin no instalado. pip install firebase-admin', file=sys.stderr)
    sys.exit(2)


# Lista que usa el sync productivo. Si el SKU no esta aca -> aparece
# "(sin precio)" en la app, aunque este en otra lista.
PESCA_PRICE_LIST_NUM = 12


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


def log(msg: str) -> None:
    print(f'[{now_iso()}] {msg}', flush=True)


def parse_sa_json() -> dict:
    """Lee y parsea FIREBASE_SERVICE_ACCOUNT env var."""
    sa_json = os.environ.get('FIREBASE_SERVICE_ACCOUNT', '').strip()
    if not sa_json:
        log('[FATAL] FIREBASE_SERVICE_ACCOUNT env var vacia')
        sys.exit(2)
    if not sa_json.startswith('{'):
        try:
            sa_json = base64.b64decode(sa_json).decode('utf-8')
        except Exception:
            pass
    try:
        return json.loads(sa_json)
    except json.JSONDecodeError as e:
        log(f'[FATAL] FIREBASE_SERVICE_ACCOUNT no es JSON valido: {e}')
        sys.exit(2)


def init_firestore(sa_data: dict):
    cred = credentials.Certificate(sa_data)
    firebase_admin.initialize_app(cred)
    return firestore.client()


def get_sl_config(db) -> dict:
    """Lee config SL de Firestore + password del env (GH Secret)."""
    snap = db.collection('app_config').document('sap_integration').get()
    if not snap.exists:
        log('[FATAL] app_config/sap_integration no existe')
        sys.exit(2)
    data = snap.to_dict() or {}
    sl = data.get('serviceLayer') or {}
    if not sl.get('enabled'):
        log('[FATAL] serviceLayer.enabled = false; no puedo loguear a SL')
        sys.exit(2)
    for k in ('url', 'companyDB', 'username'):
        if not sl.get(k):
            log(f'[FATAL] Falta campo SL en Firestore: {k}')
            sys.exit(2)
    password = os.environ.get('SAP_SL_PASSWORD') or sl.get('password') or ''
    if not password:
        log('[FATAL] Password no disponible (ni env SAP_SL_PASSWORD ni Firestore)')
        sys.exit(2)
    return {
        'url': sl['url'].rstrip('/'),
        'companyDB': sl['companyDB'],
        'username': sl['username'],
        'password': password,
    }


def sl_login(cfg: dict, session: requests.Session) -> None:
    resp = session.post(
        f"{cfg['url']}/b1s/v1/Login",
        json={
            'CompanyDB': cfg['companyDB'],
            'UserName': cfg['username'],
            'Password': cfg['password'],
        },
        timeout=30,
    )
    if not resp.ok:
        try:
            resp.encoding = 'utf-8'
            detail = resp.json().get('error', {}).get('message', {}).get('value', '')
        except Exception:
            detail = resp.text[:200]
        log(f'[FATAL] Login SL fallo: HTTP {resp.status_code} - {detail}')
        sys.exit(3)
    log('[SL] login OK')


def collect_skus() -> list:
    """Parsea SKUs desde argv o env SKUS (comma-separated o space)."""
    raw: list = []
    if len(sys.argv) > 1:
        raw = sys.argv[1:]
    else:
        env_val = os.environ.get('SKUS', '').strip()
        if env_val:
            raw = [s for s in env_val.replace(';', ',').split(',') if s.strip()]
    skus = []
    seen = set()
    for item in raw:
        for part in str(item).replace(',', ' ').split():
            s = part.strip()
            if s and s not in seen:
                seen.add(s)
                skus.append(s)
    if not skus:
        log('[FATAL] no me pasaste SKUs. Uso: python scripts/diagnose_sku_prices.py SKU1 SKU2 ...')
        sys.exit(2)
    return skus


def fetch_item_groups(cfg: dict, session: requests.Session) -> dict:
    """Devuelve {Number: GroupName} de todos los ItemGroups de SAP."""
    url = f"{cfg['url']}/b1s/v1/ItemGroups?$select=Number,GroupName"
    resp = session.get(url, timeout=30)
    if not resp.ok:
        log(f'[WARN] GET /ItemGroups HTTP {resp.status_code} - {resp.text[:200]}')
        return {}
    resp.encoding = 'utf-8'
    out = {}
    for g in resp.json().get('value', []) or []:
        no = g.get('Number')
        if no is None:
            continue
        out[int(no)] = g.get('GroupName') or ''
    log(f'[SL] ItemGroups traidos: {len(out)}')
    return out


def fetch_price_lists(cfg: dict, session: requests.Session) -> dict:
    """Devuelve {PriceListNo: {name, basePriceList, factor}}.

    Nota: en el SL de Shimano la propiedad 'PrimaryCurrency' no existe en
    el schema de 'PriceList' (HTTP 400). La moneda por item igual viene
    en ItemPrices.Currency, asi que nos alcanza con name/base/factor.
    """
    url = (
        f"{cfg['url']}/b1s/v1/PriceLists"
        '?$select=PriceListNo,PriceListName,BasePriceList,Factor'
    )
    resp = session.get(url, timeout=30)
    if not resp.ok:
        log(f'[FATAL] GET /PriceLists HTTP {resp.status_code} - {resp.text[:200]}')
        sys.exit(4)
    resp.encoding = 'utf-8'
    out = {}
    for pl in resp.json().get('value', []) or []:
        no = pl.get('PriceListNo')
        if no is None:
            continue
        out[int(no)] = {
            'name': pl.get('PriceListName') or '',
            'basePriceList': pl.get('BasePriceList'),
            'factor': pl.get('Factor'),
        }
    log(f'[SL] PriceLists traidas: {len(out)} (nro #{PESCA_PRICE_LIST_NUM} = PESCA que usa el sync)')
    return out


def fetch_item(cfg: dict, session: requests.Session, sku: str):
    """Trae un item con sus ItemPrices + flags clave. None si 404."""
    safe = sku.replace("'", "''")
    url = (
        f"{cfg['url']}/b1s/v1/Items('{safe}')"
        '?$select=ItemCode,ItemName,ItemsGroupCode,Frozen,Valid,ItemPrices'
    )
    resp = session.get(url, timeout=30)
    if resp.status_code == 404:
        return None
    if not resp.ok:
        log(f'[WARN] {sku}: HTTP {resp.status_code} - {resp.text[:200]}')
        return None
    resp.encoding = 'utf-8'
    return resp.json()


def report_item(sku: str, item, price_lists: dict) -> dict:
    """Imprime diagnostico de un SKU. Devuelve dict machine-readable."""
    print()
    print('=' * 76)
    print(f'SKU: {sku}')
    print('=' * 76)
    if item is None:
        print('  >> NO EXISTE EN SAP (HTTP 404 en /Items)')
        return {'sku': sku, 'exists_in_sap': False}
    print(f"  Nombre: {item.get('ItemName')}")
    print(f"  GroupCode: {item.get('ItemsGroupCode')} | Frozen: {item.get('Frozen')} | Valid: {item.get('Valid')}")
    prices = item.get('ItemPrices') or []
    with_price = []
    pesca_entry = None
    for ip in prices:
        no = ip.get('PriceList')
        price = ip.get('Price')
        currency = ip.get('Currency') or ''
        if no == PESCA_PRICE_LIST_NUM:
            pesca_entry = ip
        if price is not None and price != 0:
            with_price.append((no, price, currency))
    print()
    print(f'  Lista #{PESCA_PRICE_LIST_NUM} PESCA (la que usa el sync):')
    if pesca_entry is None:
        print('    >> NO HAY ENTRADA (SAP no devolvio la lista 12 para este item)')
    else:
        p = pesca_entry.get('Price')
        c = pesca_entry.get('Currency') or ''
        if p is None:
            print(f'    >> Price = null (Currency={c})  -> sync la SALTEA')
        elif p == 0:
            print(f'    >> Price = 0 (Currency={c})     -> sync la SALTEA')
        else:
            print(f'    >> Price = {priv(p)} {c}  -> deberia aparecer en la app')
    print()
    print('  Listas con precio > 0:')
    if not with_price:
        print('    (ninguna - este SKU no tiene precio en ninguna lista SAP)')
    else:
        for no, price, currency in sorted(with_price, key=lambda x: x[0]):
            meta = price_lists.get(no, {})
            nm = meta.get('name', '?')
            base = meta.get('basePriceList')
            factor = meta.get('factor')
            tag = f'#{no:<3} {nm:<30} | {priv(price)} {currency}'
            if base is not None:
                tag += f'   (base=#{base} factor={factor})'
            print('    ' + tag)
    return {
        'sku': sku,
        'exists_in_sap': True,
        'name': item.get('ItemName'),
        'group_code': item.get('ItemsGroupCode'),
        'frozen': item.get('Frozen'),
        'valid': item.get('Valid'),
        'pesca_entry_present': pesca_entry is not None,
        'pesca_price': pesca_entry.get('Price') if pesca_entry else None,
        'pesca_currency': (pesca_entry or {}).get('Currency'),
        'other_lists_with_price': [
            {'list': no, 'price': p, 'currency': c} for no, p, c in with_price
        ],
    }


def main() -> int:
    skus = collect_skus()
    log(f'SKUs a diagnosticar ({len(skus)}): {", ".join(skus)}')

    sa = parse_sa_json()
    db = init_firestore(sa)
    cfg = get_sl_config(db)

    session = requests.Session()
    ca_bundle = os.environ.get('SL_CA_BUNDLE', '').strip()
    if ca_bundle and os.path.exists(ca_bundle):
        session.verify = ca_bundle
        log(f'[SL] usando CA bundle: {ca_bundle}')

    # Leer estado en Firestore ANTES de pegarle a SAP: esto nos dice si el
    # sync escribio el precio del SKU. Si el precio esta en Firestore ->
    # bug frontend. Si no esta -> bug sync.
    print()
    print('=' * 76)
    print('ESTADO EN FIRESTORE (lo que el frontend lee):')
    print('=' * 76)
    fs_prices = {}
    fs_stocks = {}
    fs_in_catalog = {}
    try:
        price_doc = db.collection('app_config').document('price_list').get()
        if price_doc.exists:
            pd = price_doc.to_dict() or {}
            price_map_fs = pd.get('prices') or {}
            for sku in skus:
                fs_prices[sku] = price_map_fs.get(sku)
            total = pd.get('totalSkus') or len(price_map_fs)
            print(f'  app_config/price_list: totalSkus={total}; priceListNum={pd.get("priceListNum")}; updatedAt={pd.get("updatedAt")}; syncBatchId={pd.get("syncBatchId")}')
            for sku in skus:
                p = fs_prices[sku]
                print(f'    {sku}: {"NO ESTA" if p is None else f"precio = {priv(p)} ARS"}')
        else:
            print('  app_config/price_list: DOC NO EXISTE')
    except Exception as e:
        print(f'  [WARN] no pude leer app_config/price_list: {e}')
    try:
        stock_doc = db.collection('app_config').document('stock_snapshot').get()
        if stock_doc.exists:
            sd = stock_doc.to_dict() or {}
            stock_map_fs = sd.get('stock') or {}
            # 'quantities' es STRING JSON
            qty_raw = sd.get('quantities')
            qty_map_fs = {}
            if isinstance(qty_raw, str):
                try:
                    qty_map_fs = json.loads(qty_raw)
                except Exception:
                    pass
            for sku in skus:
                fs_stocks[sku] = (stock_map_fs.get(sku), qty_map_fs.get(sku))
            print(f'  app_config/stock_snapshot: totalItems={sd.get("totalItems")}; withStock={sd.get("withStock")}; updatedAt={sd.get("updatedAt")}; syncBatchId={sd.get("syncBatchId")}; source={sd.get("source")}')
            for sku in skus:
                s, q = fs_stocks[sku]
                tag = f'stock_bool={s} qty={q}' if s is not None or q is not None else 'NO ESTA'
                print(f'    {sku}: {tag}')
    except Exception as e:
        print(f'  [WARN] no pude leer app_config/stock_snapshot: {e}')
    try:
        meta_doc = db.collection('app_config').document('product_catalog_meta').get()
        if meta_doc.exists:
            md = meta_doc.to_dict() or {}
            n = int(md.get('totalChunks') or 0)
            print(f'  app_config/product_catalog_meta: totalItems={md.get("totalItems")}; totalChunks={n}; updatedAt={md.get("updatedAt")}; syncBatchId={md.get("syncBatchId")}')
            seen = {s: None for s in skus}  # None = not found, dict = chunk info
            for i in range(n):
                cs = db.collection('product_catalog').document(f'chunk_{i}').get()
                if not cs.exists:
                    continue
                cd = cs.to_dict() or {}
                lst = cd.get('items') or []
                for it in lst:
                    code = it.get('code')
                    if code in seen and seen[code] is None:
                        seen[code] = {'chunk': i, 'desc': it.get('desc'), 'fam': it.get('fam'), 'sub': it.get('sub'), 'cat': it.get('cat')}
                if all(v is not None for v in seen.values()):
                    break
            for s, info in seen.items():
                fs_in_catalog[s] = info is not None
                if info:
                    print(f'    {s}: ESTA en chunk_{info["chunk"]} desc="{info["desc"]}" fam="{info["fam"]}" sub="{info["sub"]}" cat="{info["cat"]}"')
                else:
                    print(f'    {s}: NO esta en ningun chunk de product_catalog/')
    except Exception as e:
        print(f'  [WARN] no pude leer product_catalog chunks: {e}')

    sl_login(cfg, session)

    price_lists = fetch_price_lists(cfg, session)
    item_groups = fetch_item_groups(cfg, session)

    # Dump de contexto: que numero de grupo es PESCA (el que usa el sync)
    # y que grupos existen (para interpretar el GroupCode de cada SKU).
    pesca_matches = [n for n, name in item_groups.items() if 'PESCA' in name.upper()]
    print()
    print('=' * 76)
    print('ITEMGROUPS EN SAP (nro -> nombre):')
    print('=' * 76)
    for no in sorted(item_groups):
        marker = '  <-- PESCA (el sync filtra por este)' if no in pesca_matches else ''
        print(f'  #{no:<4} {item_groups[no]}{marker}')
    print()
    print(f'Grupos con "PESCA" en el nombre: {pesca_matches}')

    results = []
    for sku in skus:
        item = fetch_item(cfg, session, sku)
        result = report_item(sku, item, price_lists)
        if item is not None:
            gc = item.get('ItemsGroupCode')
            group_name = item_groups.get(int(gc), '???') if gc is not None else '???'
            print(f'  Grupo: #{gc} = "{group_name}"')
            result['group_name'] = group_name
        results.append(result)

    print()
    print('=' * 76)
    print('RESUMEN JSON (para parsear):')
    print('=' * 76)
    print(priv(json.dumps({'results': results, 'pesca_price_list': PESCA_PRICE_LIST_NUM}, indent=2, ensure_ascii=False)))

    try:
        session.post(f"{cfg['url']}/b1s/v1/Logout", timeout=15)
    except Exception:
        pass
    return 0


if __name__ == '__main__':
    sys.exit(main())
