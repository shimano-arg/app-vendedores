"""
sync_sap_to_bigquery.py — Sync SAP B1 -> BigQuery (Power BI pipeline)

Complementa al sync_sap_to_firestore.py existente (que va solo al frontend).
Este script escribe DIRECTO a BigQuery para el pipeline Power BI:

  1) Login a SAP B1 Service Layer (creds leidas de Firestore
     app_config/sap_integration.serviceLayer — mismo pattern que el otro).
  2) Descarga:
       - Business Partners (customers): sap_bp_raw
       - Items del grupo PESCA (con stock + precio lista PESCA): sap_items_raw
       - Facturas (Invoices) ultimos 24 meses: sap_invoices_raw
       - Cotizaciones (Quotations) ultimos 24 meses: sap_quotations_raw
       - Ordenes de venta (Orders) ultimos 24 meses: sap_orders_raw  (v289+)
  3) Escribe a BigQuery con WRITE_TRUNCATE (full snapshot cada corrida).
     Cuando el volumen escale, migramos a delta por UpdateDate.

Dataset destino: app-vendedores-shimano.shimano_app (southamerica-east1).
Cada row incluye una columna _sync_timestamp (UTC ISO) para saber cuando fue
la ultima corrida.

Env vars requeridas:
  FIREBASE_SERVICE_ACCOUNT  Mismo SA JSON que sync_sap_to_firestore.py y
                            send_rendiciones_email. El SA tiene rol
                            BigQuery Data Editor + Studio User asignado
                            desde el backfill 2026-07-07.
Env vars opcionales:
  DRY_RUN                   'true' -> no escribe a BQ (para test).
  SL_INSECURE               'true' -> desactiva verify SSL en SL.
  SL_MAX_DOCS               cap de documentos por endpoint (default: sin cap).
                            Util para debug local sin pegarle a produccion.
  HISTORY_MONTHS            override de la ventana historica (default: 24).

Salidas del script:
  Exit 0  OK (o skip por serviceLayer.enabled=false).
  Exit 2  Env vars invalidas o Firestore inaccesible.
  Exit 3  Login SL fallo.
  Exit 4  SL error HTTP en algun fetch.
  Exit 5  BigQuery load fallo.
  Exit 6  No se pudo resolver el grupo PESCA en SAP.

Ejecucion:
  Local:   FIREBASE_SERVICE_ACCOUNT=$(cat sa-key.json) python scripts/sync_sap_to_bigquery.py
  GH Actions: .github/workflows/sync-sap-to-bigquery.yml (cron 13,43 * * * *)
"""
import base64
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone, timedelta
from io import BytesIO

import requests
from urllib3.exceptions import InsecureRequestWarning

# Helper reutilizable aislado para que tests unit no dependan de los
# imports pesados de BQ/Firebase (ver docstring del helper).
from sl_http_helpers import sl_get_with_retry as _sl_get_with_retry
from registro_publico import priv  # noqa: E402
import bq_incremental  # noqa: E402
from bq_particion import copiar_particion, tabla_destino  # noqa: E402

try:
    import firebase_admin
    from firebase_admin import credentials, firestore
except ImportError:
    print('[ERROR] firebase-admin no instalado. pip install firebase-admin', file=sys.stderr)
    sys.exit(2)

try:
    from google.cloud import bigquery
    from google.oauth2 import service_account
except ImportError:
    print('[ERROR] google-cloud-bigquery no instalado. pip install google-cloud-bigquery', file=sys.stderr)
    sys.exit(2)


# ============================================================
# Constantes de destino
# ============================================================
BQ_PROJECT = 'app-vendedores-shimano'
BQ_DATASET = 'shimano_app'
BQ_LOCATION = 'southamerica-east1'

BQ_TABLE_BP         = f'{BQ_PROJECT}.{BQ_DATASET}.sap_bp_raw'
BQ_TABLE_ITEMS      = f'{BQ_PROJECT}.{BQ_DATASET}.sap_items_raw'
# v777 (2026-09-03): tabla paralela para Bike (grupo 100). NO reemplaza
# sap_items_raw — es aditivo. El tablero Pesca en produccion sigue
# leyendo sap_items_raw sin cambios.
BQ_TABLE_ITEMS_BIKE = f'{BQ_PROJECT}.{BQ_DATASET}.sap_items_bike_raw'
BQ_TABLE_INVOICES   = f'{BQ_PROJECT}.{BQ_DATASET}.sap_invoices_raw'
BQ_TABLE_CREDIT_NOTES = f'{BQ_PROJECT}.{BQ_DATASET}.sap_credit_notes_raw'
BQ_TABLE_QUOTATIONS = f'{BQ_PROJECT}.{BQ_DATASET}.sap_quotations_raw'
# v289+ (2026-07-10): Sales Orders (ORDR/RDR1 en SAP). Necesarias para
# calcular el BACKORDER = Cantidad_Quotation - Cantidad_SO_generada para
# el dashboard "Inventario y Backorder" de Power BI.
BQ_TABLE_ORDERS     = f'{BQ_PROJECT}.{BQ_DATASET}.sap_orders_raw'
# v289+ (2026-07-10): Purchase Orders (OPOR/POR1 en SAP). Hoy Shimano PESCA
# NO carga POs sistematicamente (cargan el embarque cuando llega y ven a
# posteriori). A futuro van a cargar POs con fecha estimada de llegada para
# tener previsibilidad -> el dashboard va a mostrar "ASIGNADO a embarque"
# + fecha para los SKUs con PO abierta. Sincronizamos ya para tener la
# tabla lista cuando arranquen a cargarlas (sin re-codear).
BQ_TABLE_PURCHASE_ORDERS = f'{BQ_PROJECT}.{BQ_DATASET}.sap_purchase_orders_raw'
# v386+ (2026-08-03): DeliveryNotes (ODLN/DLN1 en SAP). Necesarias para el
# reporte REMITIDO en Power BI. Aunque el 99.7% de las facturas se generan
# desde el SO directo (BaseType=17, no BaseType=15), en SAP existen 18k+
# DeliveryNotes paralelas que representan el pase real a deposito. Regla
# hibrida en v_remitos_lineas: si el SO tiene Delivery -> usar la fecha
# del remito; si no -> fallback a la fecha de la factura.
BQ_TABLE_DELIVERIES      = f'{BQ_PROJECT}.{BQ_DATASET}.sap_deliveries_raw'
# v386.2+ (2026-08-04): Returns (ORIN/RIN1 en SAP). Contrapartida fisica del
# Delivery cuando el cliente devuelve mercaderia. Sin restar Returns,
# v_remitos_lineas queda inflada por las devoluciones (mismo bug conceptual
# que Credit Notes en v_facturas_sap v367).
BQ_TABLE_RETURNS         = f'{BQ_PROJECT}.{BQ_DATASET}.sap_returns_raw'
# v765+ (2026-09-01): entradas de mercaderia al deposito. Mariano pedido para
# medir "unidades recibidas mes" y contrastar contra backorder.
#   PDN = PurchaseDeliveryNotes = OPDN/PDN1 (recepcion contra Purchase Order)
#   IGN = InventoryGenEntries   = OIGN/IGN1 (entrada de inventario sin OC —
#         ajustes, transferencias, produccion, etc.)
# Ambas son entradas fisicas al warehouse. La vista v_entradas_stock las
# UNIONa y agrega familia via join a v_sap_items_enriched.
BQ_TABLE_PDN             = f'{BQ_PROJECT}.{BQ_DATASET}.sap_purchase_delivery_notes_raw'
BQ_TABLE_IGN             = f'{BQ_PROJECT}.{BQ_DATASET}.sap_inventory_gen_entries_raw'
# v768+ (2026-09-02): InventoryTransfers (OWTR/WTR1). Detectado en validacion
# post-v765: Shimano registra importaciones al dep 07 via IGN y despues las
# transfiere al dep 11 (vendible) via InventoryTransfer. Sin capturar WTR,
# v_entradas_stock reportaba 0 unidades a dep 11 en meses donde SI hubo
# entradas fisicas. WTR es la fuente real de "recibido al dep 11".
# Definicion negocio: "entrada de stock" = arribo al warehouse 11, sin
# importar el tipo de doc que lo genero.
BQ_TABLE_INV_TRANSFERS   = f'{BQ_PROJECT}.{BQ_DATASET}.sap_inventory_transfers_raw'
# v2 (2026-09-07 — sprint cobranzas Bike): cobranzas SAP.
# IncomingPayments (ORCT) trae header del pago; PaymentChecks es nested collection
# via $expand=PaymentChecks. Cada cheque genera 1 row en sap_payment_checks_raw
# con FK a la cabecera (incoming_payment_doc_entry). Idem Deposits/CheckLines.
BQ_TABLE_INCOMING_PAYMENTS = f'{BQ_PROJECT}.{BQ_DATASET}.sap_incoming_payments_raw'
BQ_TABLE_PAYMENT_CHECKS    = f'{BQ_PROJECT}.{BQ_DATASET}.sap_payment_checks_raw'
# v1553 (2026-11-05): PaymentInvoices (RCT2) — lineas que aplican cada pago a facturas
# especificas. Habilita DSO literal (fecha de cobro por OINV) en v_cobros_factura.
# Patron per-doc igual que PaymentChecks porque $expand=PaymentInvoices tambien devuelve
# HTTP 400 "invalid navigation property" en Shimano SL (confirmado vs COBRANZAS-B).
BQ_TABLE_PAYMENT_INVOICES  = f'{BQ_PROJECT}.{BQ_DATASET}.sap_incoming_payment_invoices_raw'
BQ_TABLE_DEPOSITS          = f'{BQ_PROJECT}.{BQ_DATASET}.sap_deposits_raw'
BQ_TABLE_DEPOSIT_CHECKS    = f'{BQ_PROJECT}.{BQ_DATASET}.sap_deposit_checks_raw'
BQ_TABLE_BANKS             = f'{BQ_PROJECT}.{BQ_DATASET}.sap_banks_raw'
BQ_TABLE_SALES_PERSONS     = f'{BQ_PROJECT}.{BQ_DATASET}.sap_sales_persons_raw'
BQ_TABLE_TARGETS         = f'{BQ_PROJECT}.{BQ_DATASET}.targets_raw'
# v1557 (2026-11-18): coleccion `vdi_target_altas` — altas marcadas por
# VDI/VDE por mes (modal "Target Altas" en app). Un doc por (vendor+YYYYMM)
# con array altaFsIds. Alimenta la vista v_altas_marcadas_por_mes_vendedor
# que usa Power BI en la tabla "Target - Altas De Cuentas por VDI".
BQ_TABLE_VDI_TARGET_ALTAS = f'{BQ_PROJECT}.{BQ_DATASET}.vdi_target_altas_raw'
BQ_TABLE_CAMPAIGNS       = f'{BQ_PROJECT}.{BQ_DATASET}.campaigns_raw'
# v997 (2026-09-18): waitlist_raw se alimenta desde la coleccion Firestore
# `revision_waitlist` (Lista de Espera). Cada doc tiene items[] array; en BQ
# se aplana a una row por (waitlist_doc, item). Alimenta la vista
# `v_waitlist_disponible_ars` que joinea con v_inventario para computar
# "cuanto de la Lista de Espera va a entrar SAP" en ARS.
BQ_TABLE_WAITLIST        = f'{BQ_PROJECT}.{BQ_DATASET}.waitlist_raw'

# Codigo de la lista PESCA en SAP (misma que sync_sap_to_firestore.py).
PESCA_PRICE_LIST_NUM = 12

# Warehouses no vendibles (misma logica): 05 Marketing, 06 Devoluciones.
NON_SALES_WHS = {'05', '06'}

# ============================================================
# BIKE (v777, 2026-09-03): pipeline paralelo al de PESCA.
# Diseño confirmado por COWORK/Mariano post-diagnostico Q1-Q4.
# ============================================================
# Codigo del grupo BIKE en SAP (OITB). Fallback hardcodeado — el lookup
# dinamico (resolve_bike_group_code) lo verifica por nombre 'BIKE', pero
# si algun user lo renombra en SAP el sync no se cae en silencio.
BIKE_ITEMS_GROUP_CODE_FALLBACK = 100

# Price lists Bike (confirmadas contra OITB en SAP):
#   Lista  2  "VENTAS PUBLICO"      USD    6.811 items — precio de venta base
#   Lista  7  "COSTO ARTICULO"      USD    5.381 items — costo unitario USD (cross-check)
#   Lista 11  "COSTO ARTICULO ARS"  ARS    5.386 items — costo unitario ARS (valuacion inventario)
# En este SAP el costo NO se carga como campo del Item (StandardAveragePrice
# viene null); se carga como price list. Mismo mecanismo que
# price_pesca_ars: iteramos ItemPrices[] y filtramos por (PriceList,
# Currency).
BIKE_PRICE_LIST_VENTA_USD = 2
BIKE_PRICE_LIST_COSTO_USD = 7
BIKE_PRICE_LIST_COSTO_ARS = 11

# Warehouses Bike (whitelist confirmada — 148.678 lineas de venta
# analizadas por COWORK: hasta jul-2026 salia del 01, desde ago-2026 el
# 100% del 10). Lista blanca de UN warehouse es mas robusta que lista
# negra: si aparece un warehouse nuevo, no se cuela solo en stock
# vendible.
BIKE_SALES_WHS = {'10'}       # deposito de venta (unica fuente vendible)
BIKE_TRANSITO_WHS = '02'      # transito — se guarda en columna aparte, NO suma vendible

# v778 (2026-09-03): UDFs de OITM para categorizacion Bike. Verificados por
# COWORK contra SAP: Bike NO tiene solapa "Ficha Tecnica Pesca" (donde viven
# U_P_FAMILIA/U_P_SUBFAMILIA/U_P_CATEGORIA que usa Pesca). Bike usa UDFs
# generales SIN prefijo U_P_. Todos poblados a >83% en los 9.896 items del
# grupo 100. El mapeo BQ (nombre_udf → nombre_columna) es:
#   U_MARCA        -> marca              (marca comercial: Shimano, Rockrider, etc.)
#   U_CATEG        -> clasificacion_abc  (v782: NO es categoria de producto,
#                     es clasificacion ABC de rotacion. Valores: A/B/C/D +
#                     vacios/"-". Renombrado por COWORK 2026-09-04 para
#                     evitar que se use como jerarquia de producto.)
#   U_CLASS        -> clase              (jerarquia PRODUCTO: disciplina.
#                     Ej: ROAD 1.741 | MTB 970 | GRAVEL 126)
#   U_MSS          -> mss                (jerarquia PRODUCTO: tipo/rubro.
#                     Ej: SHOES 1.748 | APPAREL 711 | COMPONENTES 377)
#   U_CATEGORIA    -> subcategoria       (jerarquia PRODUCTO: familia.
#                     Ej: ZAPATILLAS 1.754 | CASCOS 972 | GUANTES 361)
#   U_MODELCD      -> modelo             (1.603 valores)
#   U_CICLO_PROD   -> ciclo_producto     (activo/discontinuado/etc)
#   U_COS_ART_USD  -> costo_articulo_usd (v782: DESCARTADO por COWORK —
#                     carga manual inconsistente, ratio 6%-123% del cost_usd
#                     de price list 7, en algunos casos SUPERA al landed
#                     cost. Se mantiene expuesto para drill-down pero NO
#                     usar para valuacion ni COALESCE.)
# Dict ordenado — el probe los va a testear en este orden. La jerarquia
# real de producto es: mss (tipo) -> subcategoria (familia) -> clase
# (disciplina). marca corta transversalmente. clasificacion_abc es ortogonal.
BIKE_UDF_MAP = {
    'U_MARCA':        'marca',
    'U_CATEG':        'clasificacion_abc',
    'U_CLASS':        'clase',
    'U_MSS':          'mss',
    'U_CATEGORIA':    'subcategoria',
    'U_MODELCD':      'modelo',
    'U_CICLO_PROD':   'ciclo_producto',
    'U_COS_ART_USD':  'costo_articulo_usd',
}
# Solo este UDF es numerico (costo). El resto son strings.
BIKE_UDF_NUMERIC = {'U_COS_ART_USD'}

# Ventana historica default (meses). El env HISTORY_MONTHS puede overridear.
# v289 iter5 (2026-07-10): bajamos de 24 -> 12. PESCA arranco venta directa hace
# ~1 mes; 12 meses cubre estacionalidad y corta ~50% del volumen de invoices/
# quotations/orders/POs (~50% del tiempo de sync). Subir de nuevo cuando el
# historial post-Baraldo justifique.
DEFAULT_HISTORY_MONTHS = 12

# Page size del SL v10. En SL, `$top=N` funciona como "cap total" (te resta
# hasta llegar a 0), NO como page size. Para page size hay que usar el header
# `Prefer: odata.maxpagesize=N`. Se puede pedir hasta 500. Con esto Items
# pasa de 38 pags -> 2 pags (2 x 500).
SL_PAGE_SIZE = 500


# ============================================================
# Helpers
# ============================================================
def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def parse_firestore_date(v):
    """v1487 §85 (2026-10-27) — fuente única para fechas Firestore.

    Equivalente Python de src/pure/parse-date-flexible.js:parseFirestoreDate.
    Acepta los 4 tipos que vienen de Firestore y devuelve string ISO o None:
      - Firestore Timestamp (DatetimeWithNanoseconds): tiene .isoformat().
      - datetime nativo: tiene .isoformat().
      - string ISO (ej. "2026-10-26T15:14:08.550Z"): devuelve tal cual.
      - None/undefined: devuelve None.

    Fix bug sync_waitlist_from_firestore (26/10 00:05, PR #1185 §57 2026-10-23
    introdujo `updatedAt: nowIso` string en commit-pedido-core.js:1157 al
    marcar waitlist consumed). El sync asumía Timestamp → AttributeError
    'str' object has no attribute 'isoformat'. Fix: usar parse_firestore_date
    en TODOS los call-sites de .isoformat() sobre valores de Firestore.

    CLAUDE.md §85: las fechas de Firestore pueden ser Timestamp O string ISO
    simultáneamente (hay docs viejos con Timestamp + nuevos con string).
    Nunca asumir tipo; siempre pasar por parse_firestore_date (Python) o
    parseFirestoreDate (JS).
    """
    if v is None:
        return None
    if hasattr(v, 'isoformat'):
        try:
            return v.isoformat()
        except Exception:
            return None
    if isinstance(v, str):
        return v if v else None
    return None


def log(msg: str) -> None:
    print(f'[{now_iso()}] {msg}', flush=True)


def env_bool(name: str) -> bool:
    return os.environ.get(name, '').lower() in ('true', '1', 'yes')


def env_int(name: str, default: int) -> int:
    raw = os.environ.get(name, '').strip()
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def parse_sa_json() -> dict:
    """Lee y parsea FIREBASE_SERVICE_ACCOUNT env var."""
    sa_json = os.environ.get('FIREBASE_SERVICE_ACCOUNT', '').strip()
    if not sa_json:
        log('[FATAL] FIREBASE_SERVICE_ACCOUNT env var vacia')
        sys.exit(2)
    # Base64 opcional (algunos secrets managers agregan padding raro).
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


def init_firestore(sa_data: dict) -> firestore.Client:
    cred = credentials.Certificate(sa_data)
    firebase_admin.initialize_app(cred)
    return firestore.client()


def init_bigquery(sa_data: dict) -> bigquery.Client:
    """Inicializa el cliente BigQuery con las credenciales del SA."""
    creds = service_account.Credentials.from_service_account_info(sa_data)
    return bigquery.Client(project=BQ_PROJECT, credentials=creds, location=BQ_LOCATION)


def get_sl_config(db: firestore.Client) -> dict:
    """Lee config SL de Firestore + password del env (GH Secret).

    v690 hardening: password vive en GH Actions Secret `SAP_SL_PASSWORD`.
    Fallback a Firestore solo por compatibilidad legacy.
    """
    snap = db.collection('app_config').document('sap_integration').get()
    if not snap.exists:
        log('[FATAL] app_config/sap_integration no existe')
        sys.exit(2)
    data = snap.to_dict() or {}
    sl = data.get('serviceLayer') or {}
    if not sl.get('enabled'):
        log('[SKIP] serviceLayer.enabled = false. No corro sync.')
        sys.exit(0)
    required_fs = ('url', 'companyDB', 'username')
    missing = [k for k in required_fs if not sl.get(k)]
    if missing:
        log(f'[SKIP] Faltan campos SL en Firestore: {missing}')
        sys.exit(0)
    password = os.environ.get('SAP_SL_PASSWORD') or sl.get('password') or ''
    if not password:
        log('[SKIP] Password no disponible (ni env SAP_SL_PASSWORD ni Firestore).')
        sys.exit(0)
    src = 'env(SAP_SL_PASSWORD)' if os.environ.get('SAP_SL_PASSWORD') else 'firestore(legacy)'
    log(f'[info] password source: {src}')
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
            resp.encoding = 'utf-8'  # v1087: defensivo — SL a veces omite charset (ver v782)
            detail = resp.json().get('error', {}).get('message', {}).get('value', '')
        except Exception:
            detail = resp.text[:200]
        log(f'[FATAL] Login SL fallo: HTTP {resp.status_code} - {detail}')
        sys.exit(3)
    log('[SL] login OK')


def resolve_pesca_group_code(cfg: dict, session: requests.Session) -> int:
    """Lookup dinamico del ItemsGroupCode del grupo PESCA.

    2026-11-19: usa sl_get_with_retry para sobrevivir a RemoteDisconnected
    (post-400 u otros kicks de SAP SL).
    """
    path = "/b1s/v1/ItemGroups?$filter=GroupName eq 'PESCA'&$select=Number,GroupName"
    resp = sl_get_with_retry(session, f"{cfg['url']}{path}", 'resolve_pesca_group_code', timeout=30)
    if resp is None:
        log('[FATAL] no pude resolver grupo PESCA: todos los retries fallaron')
        sys.exit(6)
    if not resp.ok:
        log(f"[FATAL] no pude resolver grupo PESCA: HTTP {resp.status_code}")
        sys.exit(6)
    resp.encoding = 'utf-8'  # v1087: defensivo (ver v782)
    arr = resp.json().get('value', []) or []
    if not arr:
        log("[FATAL] no existe un grupo llamado 'PESCA' en SAP")
        sys.exit(6)
    return int(arr[0]['Number'])


def probe_bike_udfs(cfg: dict, session: requests.Session, group_code: int) -> list:
    """v778 (2026-09-03): probe individual de UDFs OITM disponibles en SL para Bike.

    SL a veces rechaza UDFs con HTTP 400 "Property 'U_X' of 'Item' is invalid"
    aunque el campo exista en OITM (Ficha Tecnica). Ya lo vimos con U_FAMILIA
    en Pesca (v527/v530). Para no perder TODOS los UDFs si uno solo falla,
    testeamos cada uno individualmente con un GET /Items?$top=1&$select=... .
    Los que responden 200 se agregan al $select del fetch principal; los que
    fallan quedan out y sus columnas van null en la tabla (schema explicito
    las mantiene existentes).

    Devuelve lista de UDFs que respondieron OK, en el orden de BIKE_UDF_MAP.
    Loguea claramente cuales pasaron y cuales no.

    Costo del probe: 8 requests HTTP con $top=1 = ~4 seg. Se corre una vez
    al inicio del pass Bike (no en cada pagina).
    """
    working = []
    rejected = []
    for udf in BIKE_UDF_MAP.keys():
        path = f"/b1s/v1/Items?$filter=ItemsGroupCode eq {group_code}&$select=ItemCode,{udf}&$top=1"
        # 2026-11-19: sl_get_with_retry sobrevive al RemoteDisconnected
        # entre probes (SAP cierra la conexión tras cada 400 del probe).
        resp = sl_get_with_retry(
            session, f"{cfg['url']}{path}", f'probe_bike_udfs/{udf}', timeout=30
        )
        if resp is None:
            log(f'[UDF-probe] {udf}: retries agotados - skip')
            rejected.append(udf)
            continue
        if resp.status_code == 200:
            working.append(udf)
        else:
            try:
                resp.encoding = 'utf-8'  # v1087: defensivo (ver v782)
                err = resp.json().get('error', {}).get('message', {}).get('value', '')
            except Exception:
                err = resp.text[:120]
            log(f'[UDF-probe] {udf}: HTTP {resp.status_code} - {err[:100]}')
            rejected.append(udf)
    log(f'[UDF-probe] BIKE UDFs OK ({len(working)}/{len(BIKE_UDF_MAP)}): {working}')
    if rejected:
        log(f'[UDF-probe] BIKE UDFs RECHAZADOS: {rejected}')
    return working


def sl_get_with_retry(
    session: requests.Session,
    url: str,
    caller: str,
    timeout: int = 30,
    headers: dict | None = None,
    max_retries: int = 2,
    retry_delay_s: float = 2.0,
):
    """Wrapper del helper reutilizable aislado en `sl_http_helpers.py`.

    2026-11-19 fix post incidente BQ: GET con retry ante RemoteDisconnected.
    La implementación real vive en `scripts/sl_http_helpers.py` para que
    tests unit no dependan de `google-cloud-bigquery` / `firebase-admin`
    (que este script importa top-level con sys.exit si faltan).

    Inyecta el `log()` del script productivo (timestamps ISO) al helper puro.
    """
    return _sl_get_with_retry(
        session,
        url,
        caller,
        timeout=timeout,
        headers=headers,
        max_retries=max_retries,
        retry_delay_s=retry_delay_s,
        log=log,
    )


def resolve_bike_group_code(cfg: dict, session: requests.Session) -> int:
    """v777: lookup dinamico del ItemsGroupCode del grupo BIKE.

    Con fallback hardcodeado a BIKE_ITEMS_GROUP_CODE_FALLBACK (100).
    A diferencia de resolve_pesca_group_code (que hace sys.exit(6) si no
    encuentra), aca fallamos abierto — el codigo 100 esta verificado
    contra 3.729 SKUs facturados y es estable. Si un user renombra el
    grupo en SAP (nombre es texto libre), el sync sigue andando en vez
    de caerse en silencio. Loguea warning para que quede visible.

    2026-11-19: usa sl_get_with_retry para sobrevivir al RemoteDisconnected
    post-400 (ver sl_get_with_retry docstring). Antes, tras el 400 del items
    UDF-probe, SAP cierra la conexión TCP; esta llamada fallaba cold con
    `ConnectionError: RemoteDisconnected` y abortaba el workflow entero.
    """
    path = "/b1s/v1/ItemGroups?$filter=GroupName eq 'BIKE'&$select=Number,GroupName"
    resp = sl_get_with_retry(session, f"{cfg['url']}{path}", 'resolve_bike_group_code', timeout=30)
    if resp is None:
        log(
            f'[WARN] lookup BIKE: todos los retries fallaron — '
            f'fallback a codigo {BIKE_ITEMS_GROUP_CODE_FALLBACK}'
        )
        return BIKE_ITEMS_GROUP_CODE_FALLBACK
    if not resp.ok:
        log(f"[WARN] lookup BIKE HTTP {resp.status_code} — fallback a codigo {BIKE_ITEMS_GROUP_CODE_FALLBACK}")
        return BIKE_ITEMS_GROUP_CODE_FALLBACK
    resp.encoding = 'utf-8'  # v1087: defensivo (ver v782)
    arr = resp.json().get('value', []) or []
    if not arr:
        log(f"[WARN] no existe grupo llamado 'BIKE' en SAP — fallback a codigo {BIKE_ITEMS_GROUP_CODE_FALLBACK}")
        return BIKE_ITEMS_GROUP_CODE_FALLBACK
    return int(arr[0]['Number'])


# ============================================================
# Fetch desde SL (paginado + retry en 401)
# ============================================================
def sl_fetch_all(cfg, session, path_base, entity_name,
                 select_fields=None, filter_expr=None, max_docs=0,
                 expand_fields=None):
    """
    Itera un endpoint OData con @odata.nextLink hasta agotar todas las paginas.
    Devuelve la lista completa de docs (dicts).

    Args:
      path_base: e.g. '/b1s/v1/Invoices'
      entity_name: para logs ('BP', 'ITEMS', etc.)
      select_fields: lista de campos para $select
      filter_expr: expresion $filter
      max_docs: cap de docs para debug (0 = sin cap)
      expand_fields: lista de navigation properties para $expand (ej.
        ['DocumentLines']). Necesario cuando el schema no incluye
        DocumentLines por default (caso StockTransfers v768.4).
    """
    parts = [path_base]
    query = []
    if filter_expr:
        query.append(f"$filter={filter_expr}")
    if select_fields:
        query.append(f"$select={','.join(select_fields)}")
    if expand_fields:
        query.append(f"$expand={','.join(expand_fields)}")
    if query:
        parts.append('?' + '&'.join(query))
    url_path = ''.join(parts)
    # v289 iter6: page size via header (no $top - $top actua como cap total).
    page_size_headers = {'Prefer': f'odata.maxpagesize={SL_PAGE_SIZE}'}

    docs = []
    page = 0
    last_progress_log = time.time()
    while url_path:
        url = url_path if url_path.startswith('http') else f"{cfg['url']}{url_path}"
        try:
            resp = session.get(url, timeout=60, headers=page_size_headers)
        except requests.RequestException as e:
            log(f'[SL/{entity_name}] error de red pag {page}: {e}. Retry en 5s.')
            time.sleep(5)
            resp = session.get(url, timeout=60, headers=page_size_headers)
        if resp.status_code == 401:
            log(f'[SL/{entity_name}] 401 - re-login y retry')
            sl_login(cfg, session)
            resp = session.get(url, timeout=60, headers=page_size_headers)
        if not resp.ok:
            try:
                resp.encoding = 'utf-8'  # v1087: defensivo (ver v782)
                detail = resp.json().get('error', {}).get('message', {}).get('value', '')
            except Exception:
                detail = resp.text[:200]
            log(f'[FATAL/{entity_name}] HTTP {resp.status_code} - {detail}. Path: {url_path}')
            sys.exit(4)
        # v782 (2026-09-04): forzar UTF-8 antes de resp.json(). SAP SL
        # responde JSON con chars UTF-8 (Ó, Ñ, acentos en item_name/UDFs
        # de clase, subcategoria, marca) pero NO siempre declara
        # `charset=utf-8` en Content-Type → requests default a ISO-8859-1
        # y decodifica mal. Reportado por COWORK: "MULTIPROPÓSITO" salia
        # como "MULTIPROPÃSITO" en v_inventario_bike.clase. Aplica a
        # todos los endpoints que traen texto (Items, BP, etc).
        resp.encoding = 'utf-8'
        body = resp.json()
        page_docs = body.get('value', []) or []
        docs.extend(page_docs)
        page += 1
        if time.time() - last_progress_log > 5:
            log(f'[SL/{entity_name}] pag {page}: {len(docs)} docs')
            last_progress_log = time.time()
        if max_docs and len(docs) >= max_docs:
            log(f'[SL/{entity_name}] cap {max_docs} alcanzado')
            docs = docs[:max_docs]
            break
        # v289 iter3 (2026-07-10): SL v10+ devuelve nextLink con @, versiones
        # viejas sin @. Chequear ambos para no cortar el paginado en pag 1.
        # (Mismo fix que ya se aplico en sync_sap_to_firestore.py)
        next_link = body.get('@odata.nextLink') or body.get('odata.nextLink')
        if not next_link:
            break
        # Normalizar: puede venir absoluto (http://...) o relativo (/b1s/...) o
        # sin barra ('Items?...').
        if next_link.startswith('http'):
            idx = next_link.find('/b1s/v1/')
            url_path = next_link[idx:] if idx >= 0 else next_link
        elif next_link.startswith('/'):
            url_path = next_link
        else:
            url_path = '/b1s/v1/' + next_link
        # Safety cap para evitar loops infinitos.
        if page > 500:
            log(f'[SL/{entity_name}] safety cap 500 paginas alcanzado, cortando')
            break
    log(f'[SL/{entity_name}] total: {len(docs)} docs en {page} paginas')
    return docs


def sl_fetch_nested_per_doc(cfg, session, doc_entries, nav_path_template, nav_property_key, entity_name, max_workers=8):
    """
    v2 (2026-09-07 — sprint cobranzas): fetch de nested collection per-doc en
    paralelo. Necesario cuando $expand=X combinado con $filter/$select devuelve
    HTTP 400 "invalid navigation property" (bug conocido de SL v10 con
    IncomingPayments/PaymentChecks y Deposits/CheckLines).

    Alternativa: hacer GET /entity(N)/nav_property individual por cada doc.
    Con max_workers=8, procesa ~2000 docs en ~1-2 min.

    Args:
      doc_entries: lista de DocEntry (int) para iterar
      nav_path_template: string con {doc_entry} placeholder, ej:
        '/b1s/v1/IncomingPayments({doc_entry})/PaymentChecks'
      nav_property_key: nombre de la key en el response que trae el array
        (ej: 'PaymentChecks', 'CheckLines'). SL devuelve la nav como key
        en el body root.

    Returns:
      dict {doc_entry: [items]} donde items puede ser lista vacia si el
      doc no tiene items nested.
    """
    result = {}
    total = len(doc_entries)
    if total == 0:
        return result

    # Copiar cookies de la session compartida a un dict — requests permite
    # pasarlos como argumento y evita el issue de thread-safety con Session.
    cookies_dict = session.cookies.get_dict()

    def _fetch_one(doc_entry):
        url = f"{cfg['url']}{nav_path_template.format(doc_entry=doc_entry)}"
        try:
            resp = requests.get(url, timeout=60, cookies=cookies_dict, verify=session.verify)
            if resp.status_code == 401:
                # Session expiro. Marcamos como None para retry global.
                return doc_entry, None
            if not resp.ok:
                # 404 o similar — nav property no existe para este doc, tratamos como vacio.
                return doc_entry, []
            resp.encoding = 'utf-8'
            body = resp.json()
            # SL devuelve la nav property como key en el root del body.
            # Preferir la key explicita. Fallback: primera key que sea lista.
            if nav_property_key in body and isinstance(body[nav_property_key], list):
                return doc_entry, body[nav_property_key]
            for k, v in body.items():
                if isinstance(v, list):
                    return doc_entry, v
            return doc_entry, []
        except Exception as e:
            log(f'[SL/{entity_name}] exception per-doc {doc_entry}: {e}')
            return doc_entry, []

    processed = 0
    needs_retry = []
    last_progress = time.time()
    with ThreadPoolExecutor(max_workers=max_workers) as executor:
        for doc_entry, items in executor.map(_fetch_one, doc_entries):
            processed += 1
            if items is None:
                needs_retry.append(doc_entry)
            else:
                result[doc_entry] = items
            if time.time() - last_progress > 5:
                log(f'[SL/{entity_name}] per-doc: {processed}/{total} ({len(needs_retry)} pendientes de retry)')
                last_progress = time.time()

    # Retry global de los 401: re-login y procesar secuencial (poco volumen esperado).
    if needs_retry:
        log(f'[SL/{entity_name}] re-login y retry de {len(needs_retry)} docs con 401')
        sl_login(cfg, session)
        cookies_dict = session.cookies.get_dict()
        for doc_entry in needs_retry:
            _, items = _fetch_one(doc_entry)
            result[doc_entry] = items if items is not None else []

    total_items = sum(len(v) for v in result.values())
    log(f'[SL/{entity_name}] per-doc completo: {total} docs / {total_items} items totales')
    return result


# ============================================================
# Normalizacion: aplanar a rows para BigQuery
# ============================================================
def load_ar_provinces_map_bq(cfg: dict, session) -> dict:
    """
    v3 (2026-09-08): mapping SAP Code -> Nombre canonico UPPERCASE para AR.
    v3.5 (2026-09-09): fallback hardcoded para las 4 provincias del sur.
    Copia funcional de load_ar_provinces_map en sync_sap_to_firestore.py.

    Fuente: /b1s/v1/States?$filter=Country eq 'AR'&$select=Code,Name
    Retorna: {'00': 'CIUDAD AUTONOMA...', '01': 'BUENOS AIRES', ..., '24': 'TIERRA DEL FUEGO'}

    NOTA (2026-09-09): SAP /States AR de Shimano SAP solo tiene configurados
    los codigos '00'-'19'. Faltan las 4 provincias del sur (NEUQUEN, LA PAMPA,
    RIO NEGRO, TIERRA DEL FUEGO — codigos AFIP 20-24) que si estan poblados
    en BPAddresses[].State de los ~189 clientes de esa region. Sin este map,
    sap_bp_raw.state queda vacio para esos clientes. Fallback hardcodeado
    con los nombres AFIP oficiales para completar el mapping.

    Cuando SAP admin agregue las provincias faltantes en OCRD.States, el
    hardcoded queda como fallback silencioso (SAP /States lo pisa si vuelve).
    """
    # Hardcoded fallback (codigos AFIP oficiales). SAP /States pisa si viene.
    AFIP_STATES_AR_FALLBACK = {
        '00': 'CIUDAD AUTONOMA DE BUENOS AIRES',
        '01': 'BUENOS AIRES',
        '02': 'CATAMARCA',
        '03': 'CORDOBA',
        '04': 'CORRIENTES',
        '05': 'ENTRE RIOS',
        '06': 'JUJUY',
        '07': 'MENDOZA',
        '08': 'LA RIOJA',
        '09': 'SALTA',
        '10': 'SAN JUAN',
        '11': 'SAN LUIS',
        '12': 'SANTA CRUZ',
        '13': 'SANTA FE',
        '14': 'SANTIAGO DEL ESTERO',
        '15': 'TUCUMAN',
        '16': 'CHACO',
        '17': 'CHUBUT',
        '18': 'FORMOSA',
        '19': 'MISIONES',
        '20': 'NEUQUEN',
        '21': 'LA PAMPA',
        '22': 'RIO NEGRO',
        # '23' NO existe en nomenclatura SAP-Shimano (0 BPs verificados
        # 2026-09-10 contra sap_bp_raw). El slot antes decia 'SANTA CRUZ'
        # duplicado con '12' — era un ghost inofensivo, removido por prolijidad.
        '24': 'TIERRA DEL FUEGO',
    }
    result = dict(AFIP_STATES_AR_FALLBACK)  # arranca con fallback
    try:
        path = "/b1s/v1/States?$filter=Country eq 'AR'&$select=Code,Name"
        resp = session.get(f"{cfg['url']}{path}", timeout=30)
        if resp.ok:
            resp.encoding = 'utf-8'  # v1087: CRITICO — /States trae nombres con acentos ("CÓRDOBA", "ENTRE RÍOS"). Ver v782.
            for state in resp.json().get('value', []):
                code = str(state.get('Code', '')).strip()
                name = str(state.get('Name', '')).strip().upper()
                if code and name:
                    result[code] = name  # SAP pisa fallback si viene
        else:
            log(f'[BP/provincias] HTTP {resp.status_code} en /States (usa fallback)')
    except Exception as e:
        log(f'[BP/provincias] WARN: {e} (usa fallback)')
    log(f'[BP/provincias] {len(result)} codigos AR (fallback + SAP /States)')
    if result:
        sample = list(result.items())[:5]
        log(f'[BP/provincias] sample: {priv(sample)}')
    return result


def flatten_bp(bp: dict, sync_ts: str, provinces_map: dict = None) -> dict:
    # v3 (2026-09-08): state ahora se pobla desde BPAddresses[].State (que trae
    # el codigo AFIP con cero a la izquierda, ej '00'=CABA, '01'=Buenos Aires,
    # '13'=Santa Fe) resuelto contra provinces_map a un nombre canonico en
    # UPPERCASE (ej 'BUENOS AIRES', 'SANTA FE').
    # Objetivo: eliminar la dependencia de C:\...\PowerBI\Bike\GEO.txt en el
    # modelo TABLERO BIKE SAR — Power BI ahora se conecta directo a
    # sap_bp_raw.state en lugar de un mapping local.
    # Fuente: /b1s/v1/BusinessPartners?$expand=BPAddresses ; se toma el
    # primer address con State no vacio (BPAddresses[0] suele ser Bill To).
    state_code_raw = ''
    state_name = ''
    for addr in (bp.get('BPAddresses') or []):
        code = (addr.get('State') or addr.get('State1') or '').strip()
        if code:
            state_code_raw = code
            if provinces_map:
                state_name = provinces_map.get(code, '')
            break
    return {
        'card_code': bp.get('CardCode'),
        'card_name': bp.get('CardName'),
        'card_type': bp.get('CardType'),
        'group_code': bp.get('GroupCode'),
        'currency': bp.get('Currency'),
        'address': bp.get('Address'),
        'city': bp.get('City'),
        'zip_code': bp.get('ZipCode'),
        # state = NOMBRE canonico en uppercase (ej 'BUENOS AIRES', 'SANTA FE').
        # Es lo que consume Power BI para el slicer de provincia.
        'state': state_name.upper() if state_name else '',
        # state_sap_code = codigo AFIP raw (con cero a la izquierda: '00',
        # '01', ..., '24'). Preservado como texto (NO int) para no perder
        # el cero de CABA. Se guarda para traceability + eventual join.
        'state_sap_code': state_code_raw,
        'country': bp.get('Country'),
        'email': bp.get('EmailAddress'),
        'phone1': bp.get('Phone1'),
        'cellular': bp.get('Cellular'),
        'pay_terms_group_code': bp.get('PayTermsGrpCode'),
        # v2 (2026-09-07): 3 campos de credit ahora poblados con los nombres SL
        # correctos (CreditLimit, no CreditLine). credit_line se mantiene como
        # alias del nuevo credit_limit para no romper vistas viejas que la
        # referencien. max_commitment y current_account_balance son columnas
        # nuevas — schema BQ se actualiza con autodetect (WRITE_TRUNCATE).
        'credit_line': bp.get('CreditLimit'),  # alias legacy
        'credit_limit': bp.get('CreditLimit'),
        'max_commitment': bp.get('MaxCommitment'),
        'current_account_balance': bp.get('CurrentAccountBalance'),
        'sales_person_code': bp.get('SalesPersonCode'),
        'notes': None,
        'valid': bp.get('Valid'),
        'frozen': bp.get('Frozen'),
        'create_date': bp.get('CreateDate'),
        'update_date': bp.get('UpdateDate'),
        # 2026-10-22 conciliacion Paiva: UDF OCRD.U_DIVISION ('1'=BIKE,
        # '2'=PESCA, '3'=BIKE & PESCA, strings legacy 'PESCA'/'BIKE & PESCA'
        # o vacio). Juan filtra el reporte "Margen Bruto por articulo" por
        # OCRD.U_DIVISION del cliente; nosotros filtramos por el ItemGroup
        # del articulo. Agregar U_DIVISION a sap_bp_raw permite reproducir el
        # criterio cliente en v_rentabilidad_bike (columna division_cliente).
        'u_division': bp.get('U_DIVISION') or bp.get('U_Division') or bp.get('U_division') or '',
        '_sync_timestamp': sync_ts,
    }


def load_local_categorization_from_html() -> dict:
    """
    v289+: replica de la funcion homonima en sync_sap_to_firestore.py.
    Lee el mapa {code: {cat, fam, sub}} desde el CSV inline `const PRODUCTS =
    [...]` en index.html del repo. Este mapping es la fuente de verdad de
    la categorizacion del catalogo pesca (cargada a mano por producto).
    SAP no tiene la categoria fina - solo el ItemsGroupCode = PESCA.

    Se usa para poblar cat/fam/sub en sap_items_raw asi Power BI puede
    hacer el treemap Familia/Subfamilia sin joins raros.

    Retorna dict vacio si no encuentra la linea (no critico).
    """
    result = {}
    html_path = os.path.join(os.path.dirname(__file__), '..', 'index.html')
    html_path = os.path.abspath(html_path)
    if not os.path.exists(html_path):
        log(f'[WARN] index.html no encontrado en {html_path}, no puedo leer categorias')
        return result
    try:
        with open(html_path, 'r', encoding='utf-8', errors='ignore') as f:
            for line in f:
                stripped = line.lstrip()
                if stripped.startswith('const PRODUCTS = ['):
                    json_part = stripped[len('const PRODUCTS = '):].rstrip()
                    if json_part.endswith(';'):
                        json_part = json_part[:-1]
                    try:
                        arr = json.loads(json_part)
                    except json.JSONDecodeError as e:
                        log(f'[WARN] no pude parsear PRODUCTS inline: {e}')
                        return result
                    for p in arr:
                        code = (p.get('code') or '').strip()
                        if not code:
                            continue
                        if p.get('cat') or p.get('fam') or p.get('sub'):
                            result[code] = {
                                'cat': p.get('cat') or '',
                                'fam': p.get('fam') or '',
                                'sub': p.get('sub') or '',
                            }
                    break
    except Exception as e:
        log(f'[WARN] load_local_categorization_from_html: {e}')
    log(f'[cat] {len(result)} items con categorizacion en index.html')
    return result


# Cache modulo-level: cargar el CSV una sola vez por corrida.
_LOCAL_CATEGORIZATION_CACHE = None


def get_local_categorization() -> dict:
    global _LOCAL_CATEGORIZATION_CACHE
    if _LOCAL_CATEGORIZATION_CACHE is None:
        _LOCAL_CATEGORIZATION_CACHE = load_local_categorization_from_html()
    return _LOCAL_CATEGORIZATION_CACHE


def flatten_item(item: dict, price_list_num: int, sync_ts: str) -> dict:
    """Aplana un Item de SAP para BQ: suma stock vendible + extrae precio PESCA + costo por warehouse."""
    def _safe_float(x):
        try:
            return float(x) if x is not None else None
        except (TypeError, ValueError):
            return None
    total_qty = 0.0
    whs_stock = {}      # v839+ (2026-09-08): valores = InStock - Committed (NETO)
    whs_committed = {}  # v839+: committed puro por warehouse
    # v289 iter2: costo ponderado por warehouse (SUM stock*costo / SUM stock).
    # StandardAveragePrice viene por deposito en algunos SAP; si no, dejamos None.
    weighted_cost_num = 0.0
    weighted_cost_den = 0.0
    for w in (item.get('ItemWarehouseInfoCollection') or []):
        whs_code = w.get('WarehouseCode') or ''
        try:
            in_stock = float(w.get('InStock') or 0)
            cmt = float(w.get('Committed') or 0)
        except (TypeError, ValueError):
            in_stock = 0.0
            cmt = 0.0
        # v839+ (2026-09-08): stock NETO = InStock - Committed. Fix bug
        # SKUs con committed=in_stock aparecian como "disponibles" en el CRM
        # y llegaban a SAP como pedidos que despues quedaban en backorder.
        qty = max(in_stock - cmt, 0)
        whs_stock[whs_code] = qty
        if cmt > 0:
            whs_committed[whs_code] = cmt
        if whs_code in NON_SALES_WHS:
            continue
        total_qty += qty
        # Costo promedio ponderado de warehouses vendibles.
        c = _safe_float(w.get('StandardAveragePrice'))
        if c is not None and c > 0 and qty > 0:
            weighted_cost_num += c * qty
            weighted_cost_den += qty
    price_pesca = None
    for ip in (item.get('ItemPrices') or []):
        if ip.get('PriceList') == price_list_num:
            p = ip.get('Price')
            if p is not None:
                try:
                    price_pesca = float(p)
                except (TypeError, ValueError):
                    pass
            break
    # v782 (2026-09-04): fix bonus Pesca — poblar cost_avg_ars desde price
    # list 11 "COSTO ARTICULO ARS" (mismo mecanismo que Bike v777).
    # v790 (2026-09-04): sin filtro Currency — probó ser incorrecto porque
    # la lista 11 en Pesca es 771/773 en USD (verificado en probe). Escribir
    # USD en una columna llamada cost_avg_ars deja el nombre mintiendo.
    # v792 (2026-09-04, COWORK): reversion del enfoque agnostico. Diseno
    # correcto: 2 columnas separadas por currency, cada una con nombre
    # veraz. La lista 11 se lee 2 veces (una por moneda) y los valores
    # van a columnas distintas. El TC lo aplica Power BI del lado modelo
    # con doc_rate.
    cost_from_list11_ars, _ = _find_price_by_list_currency(
        item.get('ItemPrices'), BIKE_PRICE_LIST_COSTO_ARS, expected_currency='ARS',
    )
    cost_from_list11_usd, _ = _find_price_by_list_currency(
        item.get('ItemPrices'), BIKE_PRICE_LIST_COSTO_ARS, expected_currency='USD',
    )
    weighted_cost_avg = (weighted_cost_num / weighted_cost_den) if weighted_cost_den > 0 else None
    # cost_avg_ars = SOLO valores en ARS (mantiene el nombre veraz). Fallback
    # a weighted_cost_avg por backward compat (siempre null en este SAP).
    cost_avg = cost_from_list11_ars if cost_from_list11_ars is not None else weighted_cost_avg
    # cost_usd = SOLO valores en USD desde lista 11. En Pesca cubre ~771
    # items; en Bike la usarian los ~100 items que tienen la lista 11 en
    # USD (COWORK verifico contra data). El TC se aplica en Power BI si
    # se necesita valuacion en ARS.
    cost_usd = cost_from_list11_usd
    # last_purchase queda para compat con el schema (siempre None hasta que
    # este SAP exponga LastPurchasePrice o algun campo equivalente).
    last_purchase = None
    avg_std = cost_avg
    # v289+: buscar la categorizacion cat/fam/sub del catalogo pesca.
    # v527 (2026-08-14): fallback a UDFs de SAP (U_CATEGORIA/U_FAMILIA/
    # U_SUBFAMILIA de OITM Ficha Tecnica Pesca) cuando el SKU no esta en
    # index.html PRODUCTS. Antes ~92 SKUs quedaban con cat/fam/sub vacios
    # aunque SAP los tenia cargados (ej: CVC70H con SUBFAMILIA "FW Casting"
    # en SAP salia "SIN SUBFAMILIA" en Power BI).
    cat_all = get_local_categorization()
    _cat_map = cat_all.get(item.get('ItemCode') or '', {})
    _cat_local = (_cat_map.get('cat') or '').strip()
    _fam_local = (_cat_map.get('fam') or '').strip()
    _sub_local = (_cat_map.get('sub') or '').strip()
    # UDFs SAP (fallback). Si vienen None (UDF no existe con ese nombre),
    # queda '' y no hay side-effect.
    _cat_sap = (item.get('U_CATEGORIA') or '').strip() if item.get('U_CATEGORIA') else ''
    _fam_sap = (item.get('U_FAMILIA') or '').strip() if item.get('U_FAMILIA') else ''
    _sub_sap = (item.get('U_SUBFAMILIA') or '').strip() if item.get('U_SUBFAMILIA') else ''
    return {
        'item_code': item.get('ItemCode'),
        'item_name': item.get('ItemName'),
        'foreign_name': item.get('ForeignName'),
        'items_group_code': item.get('ItemsGroupCode'),
        'valid': item.get('Valid'),
        'frozen': item.get('Frozen'),
        'create_date': item.get('CreateDate'),
        'update_date': item.get('UpdateDate'),
        # v1131 (2026-10-05): WHS 11 only, alineado con CLAUDE.md §26 y con
        # sync_sap_to_firestore.has_stk. Antes sumaba total_qty (todos los
        # whs menos 05/06), que inflaba 'vendible' con 07=muestras, 12=transito,
        # 98=cuarentena. Caso disparador: CIS151HGC tenia 1u en whs 07, bot
        # WhatsApp (que lee stock_total_sellable>0) decia "DISPONIBLE 11: 1"
        # mientras la app (que ya filtra whs 11) decia "SIN STOCK". Ahora la
        # columna significa lo que su nombre dice: unidades realmente vendibles.
        'stock_total_sellable': int(round(whs_stock.get('11', 0))),
        'stock_by_warehouse_json': json.dumps(whs_stock, default=str) if whs_stock else None,
        # v839+ (2026-09-08): committed por warehouse. Transparencia + join.
        'committed_by_warehouse_json': json.dumps(whs_committed, default=str) if whs_committed else None,
        'price_pesca_ars': price_pesca,
        # v289+: costos del item (2 fuentes de SAP para redundancia).
        # Power BI usa COALESCE(cost_avg_ars, cost_last_purchase_ars) para
        # tener siempre un valor razonable.
        'cost_last_purchase_ars': last_purchase,
        # v782+: cost_avg_ars = price list 11 SOLO con Currency=ARS (2 items
        # en Pesca). Preserva la semantica ARS del nombre. Fallback a
        # weighted_cost_avg por backward compat (null en este SAP).
        'cost_avg_ars': avg_std,
        # v794 (2026-09-04): renombrada de cost_usd → cost_list11_usd para
        # evitar colision de nombres con sap_items_bike_raw.cost_usd (que
        # viene de price list 7, no de la 11). Verificado por COWORK contra
        # el modelo Bike: la lista 7 cubre 99.1% de los items Bike con
        # stock, la lista 11 USD solo aporta ~100 items ya cubiertos por
        # la 7 → no vale agregar cost_list11_usd a Bike. En Pesca es la
        # unica fuente USD (lista 7 no cargada), asi que el nombre explicito
        # cost_list11_usd deja claro de que lista sale.
        'cost_list11_usd': cost_usd,
        # v289/v527: categorizacion prioridad = catalogo local (index.html
        # PRODUCTS) -> UDFs SAP OITM (fallback). Los SKUs cargados en
        # index.html mantienen la categorizacion curada (mas fina, con
        # sub-familia comercial); los que solo estan en SAP toman los
        # valores del maestro.
        'cat': _cat_local or _cat_sap,
        'fam': _fam_local or _fam_sap,
        'sub': _sub_local or _sub_sap,
        # v827+ (2026-09-08): UDF U_CICLO_PROD para detectar PRE LANZAMIENTO
        # (SKUs con stock fisico pero no vendibles). App vendedores lo trata
        # como stock=0 + badge; tablero PBI puede filtrar/segmentar por este
        # campo. Valores tipicos: 'PRE LANZAMIENTO', 'ACTIVO', 'DISCONTINUADO', ''
        'ciclo_producto': (item.get('U_CICLO_PROD') or '').strip() if item.get('U_CICLO_PROD') else None,
        '_sync_timestamp': sync_ts,
    }


def _find_price_by_list_currency(item_prices, price_list_num, expected_currency=None):
    """v777: helper para pescar Price de ItemPrices[] filtrando por lista + moneda.

    En Bike las listas son mixtas de moneda (ej lista 11 = 5.386 filas ARS
    + 100 filas USD; lista 2 = 6.811 USD + 28 ARS). No podemos asumir
    moneda por numero de lista — hay que verificar Currency por fila.

    Si expected_currency=None, devuelve el primer Price que matchee la
    lista sin filtrar moneda (para el caso donde no importa).

    Devuelve tupla (price_float, currency_str) o (None, None) si no
    matchea nada.
    """
    def _safe_float(x):
        try:
            return float(x) if x is not None else None
        except (TypeError, ValueError):
            return None
    for ip in (item_prices or []):
        if ip.get('PriceList') != price_list_num:
            continue
        curr = ip.get('Currency')
        if expected_currency and curr != expected_currency:
            continue
        p = _safe_float(ip.get('Price'))
        if p is not None:
            return (p, curr)
    return (None, None)


def flatten_item_bike(item: dict, sync_ts: str) -> dict:
    """v777 (2026-09-03): aplana un Item de SAP grupo BIKE para BQ.

    Diferencias vs flatten_item() (Pesca):
    - stock_total_sellable = suma SOLO del warehouse 10 (whitelist), en
      vez de "todos excepto 05/06" (blacklist). Justificacion COWORK:
      Bike vende solo desde el 10, tener whitelist evita que warehouses
      nuevos se cuelen automaticamente.
    - stock_transito: nueva columna, valor del warehouse 02, guardado
      SEPARADO del vendible (no se suma).
    - price_bike_usd: de ItemPrices[] con PriceList=2 y Currency='USD'
      (la lista 2 base de venta tiene 6.811 items USD + 28 ARS, filtramos
      USD para no meter excepciones al modelo).
    - cost_avg_ars: de ItemPrices[] con PriceList=11 y Currency='ARS'
      (5.386 items, valuacion inventario al costo en pesos).
    - cost_usd: de ItemPrices[] con PriceList=7 (COSTO ARTICULO USD,
      5.381 items, control cruzado).
    - stock_by_warehouse_json: mismo formato que Pesca ({wh: qty}).
    - NO trae cat/fam/sub — Bike no tiene el catalogo local de PESCA en
      index.html PRODUCTS ni los UDFs U_CATEGORIA/U_FAMILIA/U_SUBFAMILIA.
      Si mas adelante se define categorizacion para Bike, se agrega.
    - NO trae cost_last_purchase_ars — descartado explicito por COWORK.
    """
    def _safe_float(x):
        try:
            return float(x) if x is not None else None
        except (TypeError, ValueError):
            return None

    # === Stock por warehouse ===
    # v839+ (2026-09-08): stock NETO = InStock - Committed (fix Mariano).
    stock_sellable = 0.0
    stock_transito = 0.0
    whs_stock = {}
    whs_committed = {}
    for w in (item.get('ItemWarehouseInfoCollection') or []):
        whs_code = w.get('WarehouseCode') or ''
        try:
            in_stock = float(w.get('InStock') or 0)
            cmt = float(w.get('Committed') or 0)
        except (TypeError, ValueError):
            in_stock = 0.0
            cmt = 0.0
        qty = max(in_stock - cmt, 0)
        whs_stock[whs_code] = qty
        if cmt > 0:
            whs_committed[whs_code] = cmt
        if whs_code in BIKE_SALES_WHS:
            stock_sellable += qty
        if whs_code == BIKE_TRANSITO_WHS:
            stock_transito += qty

    # === Precio de venta (USD) ===
    price_venta_usd, _ = _find_price_by_list_currency(
        item.get('ItemPrices'), BIKE_PRICE_LIST_VENTA_USD, expected_currency='USD',
    )

    # === Costo ARS (para valuacion inventario en pesos) ===
    cost_ars, _ = _find_price_by_list_currency(
        item.get('ItemPrices'), BIKE_PRICE_LIST_COSTO_ARS, expected_currency='ARS',
    )

    # === Costo USD (control cruzado) ===
    cost_usd, _ = _find_price_by_list_currency(
        item.get('ItemPrices'), BIKE_PRICE_LIST_COSTO_USD, expected_currency='USD',
    )

    # === UDFs OITM Bike (v778, 2026-09-03) ===
    # Los 8 UDFs se extraen si vinieron en el $select (definido por
    # probe_bike_udfs). Si no vinieron, .get() devuelve None y la columna
    # queda null. El schema BQ explicito las mantiene siempre.
    # Strings: strip + None si empty. Numeric: _safe_float.
    def _strip_or_none(x):
        if x is None:
            return None
        s = str(x).strip()
        return s if s else None
    udf_cols = {}
    for udf_name, col_name in BIKE_UDF_MAP.items():
        raw = item.get(udf_name)
        if udf_name in BIKE_UDF_NUMERIC:
            udf_cols[col_name] = _safe_float(raw)
        else:
            udf_cols[col_name] = _strip_or_none(raw)

    row = {
        'item_code': item.get('ItemCode'),
        'item_name': item.get('ItemName'),
        'foreign_name': item.get('ForeignName'),
        'items_group_code': item.get('ItemsGroupCode'),
        'valid': item.get('Valid'),
        'frozen': item.get('Frozen'),
        'create_date': item.get('CreateDate'),
        'update_date': item.get('UpdateDate'),
        # Stock: solo warehouse 10 es vendible; el 02 se guarda aparte.
        'stock_total_sellable': int(round(stock_sellable)),
        'stock_transito': int(round(stock_transito)),
        'stock_by_warehouse_json': json.dumps(whs_stock, default=str) if whs_stock else None,
        # v839+ (2026-09-08): committed por warehouse.
        'committed_by_warehouse_json': json.dumps(whs_committed, default=str) if whs_committed else None,
        # Precio + costos desde price lists (SL rechaza campos costo a nivel Item).
        'price_bike_usd': price_venta_usd,
        'cost_avg_ars': cost_ars,
        'cost_usd': cost_usd,
        '_sync_timestamp': sync_ts,
    }
    # Merge de UDFs (marca, categoria, clase, mss, subcategoria, modelo,
    # ciclo_producto, costo_articulo_usd).
    row.update(udf_cols)
    return row


def flatten_doc(doc: dict, doc_type: str, sync_ts: str) -> dict:
    """
    Aplana una factura o cotizacion. DocumentLines (array anidado) se guarda
    como JSON string en la columna lines_json para no explotar el schema.
    Cuando armemos las vistas curadas de Fase 2 haremos UNNEST desde ahi.
    """
    lines = doc.get('DocumentLines') or []
    return {
        'doc_type': doc_type,
        'doc_entry': doc.get('DocEntry'),
        'doc_num': doc.get('DocNum'),
        'doc_date': doc.get('DocDate'),
        'doc_due_date': doc.get('DocDueDate'),
        'document_status': doc.get('DocumentStatus'),
        'cancelled': doc.get('Cancelled'),
        'card_code': doc.get('CardCode'),
        'card_name': doc.get('CardName'),
        'doc_currency': doc.get('DocCurrency'),
        'doc_total': doc.get('DocTotal'),
        'doc_total_fc': doc.get('DocTotalFc'),
        'doc_rate': doc.get('DocRate'),
        'discount_percent': doc.get('DiscountPercent'),
        'total_discount': doc.get('TotalDiscount'),
        # v302+ (2026-07-20): PaidToDate para calcular deuda por vendedor.
        # DocumentBalance NO existe en el schema Shimano (SL 400).
        # El saldo se calcula en la vista v_deuda_por_vendedor como
        # doc_total - paid_to_date. Solo poblado para INVOICE (facturas);
        # en QUOTATION/ORDER/PO viene null y no molesta.
        'paid_to_date': doc.get('PaidToDate'),
        'sales_person_code': doc.get('SalesPersonCode'),
        'comments': doc.get('Comments'),
        'jrnl_memo': doc.get('JournalMemo'),
        'payment_group_code': doc.get('PaymentGroupCode'),
        'series': doc.get('Series'),
        'create_date': doc.get('CreationDate'),
        'update_date': doc.get('UpdateDate'),
        # 2026-10-22 conciliacion Paiva: numero fiscal AFIP. FolioNumberFrom y
        # FolioNumberTo son identicos en facturas Shimano (todas tienen 1 renglon
        # fiscal); se preservan ambos para el UNION con otras entities.
        # FolioPrefixString es el codigo numerico de Punto de Venta ('3' = PV3,
        # etc). Para formar '00003-00043006' hay que left-pad ambos a 5 digitos.
        # Si FolioPrefixString no viene (NC/Order/PO), queda null y la vista
        # cae a solo doc_num.
        'fol_num_from': doc.get('FolioNumberFrom'),
        'fol_num_to': doc.get('FolioNumberTo'),
        'folio_pref': doc.get('FolioPrefixString'),
        'lines_count': len(lines),
        'lines_json': json.dumps(lines, default=str) if lines else None,
        '_sync_timestamp': sync_ts,
    }


# ============================================================
# COBRANZAS v2 (2026-09-07): flatten para IncomingPayments/Deposits/Banks.
# Doc BIKE DASHBOARD/INFORME_SAP_INVESTIGACION_2026-09-07.md tiene el schema
# real de cada entity confirmado via SL directo.
# ============================================================
def flatten_incoming_payment(pay: dict, sync_ts: str) -> dict:
    """
    Cabecera del IncomingPayment (ORCT). Los cheques van aparte en
    sap_payment_checks_raw via flatten_payment_check. 67% de los pagos Bike
    son TransferSum > 0 (transferencia bancaria); el resto CashSum + Cheque.
    """
    return {
        'doc_entry': pay.get('DocEntry'),
        'doc_num': pay.get('DocNum'),
        'doc_type': pay.get('DocType'),
        'doc_date': pay.get('DocDate'),
        'due_date': pay.get('DueDate'),
        'card_code': pay.get('CardCode'),
        'card_name': pay.get('CardName'),
        'doc_currency': pay.get('DocCurrency'),
        'doc_rate': pay.get('DocRate'),
        # Montos: CashSum efectivo, TransferSum transferencia bancaria (con
        # TransferDate = fecha real de acreditacion para transferencias),
        # BillOfExchangeAmount cheque total en ARS. Las tres suman el pago.
        'cash_sum': pay.get('CashSum'),
        'transfer_sum': pay.get('TransferSum'),
        'transfer_date': pay.get('TransferDate'),
        'transfer_account': pay.get('TransferAccount'),
        'transfer_reference': pay.get('TransferReference'),
        'bill_of_exchange_amount': pay.get('BillOfExchangeAmount'),
        'series': pay.get('Series'),
        'bank_code': pay.get('BankCode'),
        'bank_account': pay.get('BankAccount'),
        'cancelled': pay.get('Cancelled'),
        'journal_remarks': pay.get('JournalRemarks'),
        'remarks': pay.get('Remarks'),
        'reference_1': pay.get('Reference1'),
        'reference_2': pay.get('Reference2'),
        'payment_type': pay.get('PaymentType'),
        'authorization_status': pay.get('AuthorizationStatus'),
        # UDFs relevantes de ORCT (integracion BBVA + estado interno). El
        # discovery mostro 16 UDFs; solo mapeamos los que aportan a cobranzas.
        'u_estado': pay.get('U_Estado'),
        'u_rendicion': pay.get('U_Rendicion'),
        'u_detalle_transferencia': pay.get('U_detTansf'),
        'u_status_bbva': pay.get('U_StatusBBVA'),
        'u_id_bbva': pay.get('U_IdBBVA'),
        '_sync_timestamp': sync_ts,
    }


def flatten_payment_check(check: dict, payment_doc_entry: int, payment_doc_date, payment_card_code: str, sync_ts: str) -> dict:
    """
    Cheque individual de un IncomingPayment. Fan-out: 1 pago con N cheques
    -> N rows. Discovery clave: ECheck='tYES' distingue echeq (99.83% Bike 12m)
    de cheque fisico. CheckAbsEntry es el link a Deposit.CheckLines.CheckKey.
    """
    return {
        # FK a la cabecera del pago (para hacer join en vistas).
        'payment_doc_entry': payment_doc_entry,
        'payment_doc_date': payment_doc_date,
        'payment_card_code': payment_card_code,
        # Campos del cheque.
        'line_num': check.get('LineNum'),
        'check_number': check.get('CheckNumber'),
        # CheckAbsEntry = key unico del cheque en SAP. Este es el campo que
        # matchea con Deposit.CheckLines.CheckKey para saber si el cheque
        # fue depositado. Discovery: 99.83% son echeq que NO usan Deposits.
        'check_abs_entry': check.get('CheckAbsEntry'),
        'due_date': check.get('DueDate'),
        'check_sum': check.get('CheckSum'),
        'currency': check.get('Currency'),
        'bank_code': check.get('BankCode'),
        'branch': check.get('Branch'),
        'accountt_num': check.get('AccounttNum'),  # sic: SAP schema usa 3 t's
        'check_account': check.get('CheckAccount'),
        'country_code': check.get('CountryCode'),
        # ECheck 'tYES'/'tNO': flag primario echeq vs fisico. Discovery Bike
        # 12m: 1774 de 1777 cheques son echeq (99.83%).
        'e_check': check.get('ECheck'),
        # Trnsfrable 'tYES'/'tNO': cheque a la orden vs cruzado (transferible).
        'trnsfrable': check.get('Trnsfrable'),
        'manual_check': check.get('ManualCheck'),
        'endorse': check.get('Endorse'),
        'endorsable_check_no': check.get('EndorsableCheckNo'),
        'originally_issued_by': check.get('OriginallyIssuedBy'),
        'fiscal_id': check.get('FiscalID'),
        'details': check.get('Details'),
        '_sync_timestamp': sync_ts,
    }


def flatten_payment_invoice(inv_line: dict, payment_doc_entry: int, payment_doc_date,
                            payment_card_code: str, payment_cancelled: str, sync_ts: str) -> dict:
    """
    v1553 (2026-11-05): linea de PaymentInvoices (RCT2) que aplica un IncomingPayment
    a una factura (OINV) o nota de credito. Fan-out: 1 pago con N facturas aplicadas
    -> N rows en sap_incoming_payment_invoices_raw. Habilita DSO literal via join
    contra v_facturas_sap.

    Campos clave:
      - payment_doc_entry (FK ORCT): header del pago.
      - payment_doc_date: fecha SAP del pago (ORCT.DocDate = fecha de cobro).
      - invoice_doc_entry (FK OINV): factura aplicada.
      - invoice_type: 'it_Invoice' / 'it_CreditNote' / 'it_DownPayment'.
      - sum_applied: monto aplicado a esa factura en ARS (prorrateado del total del pago).
      - applied_sys_amount: idem en moneda de la casa (si doc_currency != 'ARS', convertido).
      - sum_applied_fc: idem en moneda extranjera si corresponde.
      - payment_cancelled: 'tYES'/'tNO' heredado del header para filtrar en la vista
        sin join al header.
    """
    return {
        # FK a la cabecera del pago (para hacer join en vistas).
        'payment_doc_entry': payment_doc_entry,
        'payment_doc_date': payment_doc_date,
        'payment_card_code': payment_card_code,
        'payment_cancelled': payment_cancelled,
        # Datos de la factura aplicada.
        'line_num': inv_line.get('LineNum'),
        'invoice_doc_entry': inv_line.get('DocEntry'),
        # InvoiceType enum SAP: it_Invoice / it_CreditNote / it_DownPayment / it_PayOnAccount.
        'invoice_type': inv_line.get('InvoiceType'),
        'doc_rate': inv_line.get('DocRate'),
        # Montos aplicados. SumApplied = monto en moneda local (ARS) aplicado a esta factura.
        # AppliedSys = idem en moneda de la casa. SumAppliedFC = moneda extranjera.
        'sum_applied': inv_line.get('SumApplied'),
        'applied_sys_amount': inv_line.get('AppliedSys'),
        'sum_applied_fc': inv_line.get('AppliedFC'),
        '_sync_timestamp': sync_ts,
    }


def flatten_deposit(dep: dict, sync_ts: str) -> dict:
    """
    Cabecera del Deposit (ODPS). DepositType 'dtChecks' domina en Bike (los
    Deposits son mayormente para cheques fisicos; los echeqs NO pasan por
    aca — se acreditan directo). AbsEntry es el ID unico (no DocEntry).
    """
    return {
        'abs_entry': dep.get('AbsEntry'),
        'deposit_number': dep.get('DepositNumber'),
        'deposit_type': dep.get('DepositType'),
        'deposit_date': dep.get('DepositDate'),
        'deposit_currency': dep.get('DepositCurrency'),
        'deposit_account': dep.get('DepositAccount'),
        'deposit_account_type': dep.get('DepositAccountType'),
        'depositor_name': dep.get('DepositorName'),
        'bank': dep.get('Bank'),
        'bank_account_num': dep.get('BankAccountNum'),
        'bank_branch': dep.get('BankBranch'),
        'bank_reference': dep.get('BankReference'),
        'total_lc': dep.get('TotalLC'),
        'total_fc': dep.get('TotalFC'),
        'total_sc': dep.get('TotalSC'),
        'doc_rate': dep.get('DocRate'),
        'series': dep.get('Series'),
        'journal_remarks': dep.get('JournalRemarks'),
        'reconcile_after_deposit': dep.get('ReconcileAfterDeposit'),
        'check_deposit_type': dep.get('CheckDepositType'),
        '_sync_timestamp': sync_ts,
    }


def flatten_deposit_check(check: dict, deposit_abs_entry: int, deposit_date, sync_ts: str) -> dict:
    """
    CheckLine de un Deposit. Fan-out: 1 deposit con N cheques -> N rows.
    CheckKey es el link a PaymentCheck.CheckAbsEntry. Discovery Bike:
    solo ~13% de los cheques matchean con un deposit (los echeqs no).
    """
    return {
        # FK a la cabecera del deposit.
        'deposit_abs_entry': deposit_abs_entry,
        'deposit_date': deposit_date,
        # CheckKey = link cross-entity (matchea con payment.check_abs_entry).
        'check_key': check.get('CheckKey'),
        'check_number': check.get('CheckNumber'),
        'bank': check.get('Bank'),
        'branch': check.get('Branch'),
        'account_number': check.get('AccountNumber'),
        'check_date': check.get('CheckDate'),
        'check_amount': check.get('CheckAmount'),
        'check_currency': check.get('CheckCurrency'),
        'customer': check.get('Customer'),
        'cash_check': check.get('CashCheck'),
        'deposited': check.get('Deposited'),
        'transferred': check.get('Transferred'),
        '_sync_timestamp': sync_ts,
    }


def flatten_bank(bank: dict, sync_ts: str) -> dict:
    """
    Catalogo de bancos (ODSC). 86 rows totales en SAP Shimano. Necesario
    para cruzar BankCode de PaymentChecks a BankName (ej: BankCode=285 ->
    BANCO MACRO S.A.). Discovery: top 8 bancos concentran 51% del volumen.
    """
    return {
        'bank_code': bank.get('BankCode'),
        'bank_name': bank.get('BankName'),
        'country_code': bank.get('CountryCode'),
        'swift_no': bank.get('SwiftNo'),
        'iban': bank.get('IBAN'),
        'absolute_entry': bank.get('AbsoluteEntry'),
        'account_for_outgoing_checks': bank.get('AccountforOutgoingChecks'),
        'branch_for_outgoing_checks': bank.get('BranchforOutgoingChecks'),
        'next_check_number': bank.get('NextCheckNumber'),
        'default_bank_account_key': bank.get('DefaultBankAccountKey'),
        '_sync_timestamp': sync_ts,
    }


def flatten_sales_person(p: dict, sync_ts: str) -> dict:
    """Vendedor de SAP (OSLP). En BigQuery los documentos y clientes solo traen el código."""
    return {
        'sales_person_code': p.get('SalesEmployeeCode'),
        'sales_person_name': (p.get('SalesEmployeeName') or '').strip() or None,
        'active': p.get('Active'),
        '_sync_timestamp': sync_ts,
    }


# ============================================================
# Carga a BigQuery (WRITE_TRUNCATE)
# ============================================================
def sync_targets_from_firestore(db: firestore.Client, sync_ts: str) -> list:
    """Lee la coleccion `targets` de Firestore y aplana a rows para BQ.
    Fields cargados por la app (ver index.html: saveTargets):
      sellerId       STRING   vendorKey uppercase, ej 'GONZALO DE LA ROSA'
      year           INT      2026, 2027, ...
      month          INT      0-11 (indice del array MESES 0-indexed)
      targetArs      NUMBER   objetivo del mes en ARS (suma de las familias)
      targetByFamily MAP      v310+: desglose por familia REEL/CANAS/LINEAS
      updatedAt      TS
      updatedBy      STRING   uid
      updatedByEmail STRING

    v310+: targetByFamily se aplana a columnas explicitas target_reel_ars,
    target_canas_ars, target_lineas_ars. Docs viejos sin targetByFamily
    (pre-v310) quedan con esas columnas en null; v_targets usa COALESCE
    para exponer el target_ars global igual que antes.

    NOTA: el schema resultante en BQ preserva month 0-11. La conversion
    a 1-12 vive en la vista v_targets para no romper la fidelidad de la
    tabla staging."""
    log('[TARGETS] leyendo coleccion targets de Firestore...')
    rows = []
    for d in db.collection('targets').stream():
        data = d.to_dict() or {}
        try:
            target = float(data.get('targetArs', 0) or 0)
        except (TypeError, ValueError):
            log(f'[TARGETS] skip {d.id}: targetArs invalido ({data.get("targetArs")!r})')
            continue
        if target <= 0:
            continue  # skip meses sin cargar
        updated_at = data.get('updatedAt')
        by_fam = data.get('targetByFamily') or {}
        def _safe_num(v):
            try: return float(v) if v is not None else None
            except (TypeError, ValueError): return None
        # v1152 (2026-10-06): targetVisitas (cantidad entera, independiente del
        # target_ars). Introducido en app v1131. Pedido Mariano: previsualizar
        # en PowerBI el objetivo mensual de visitas por VDE.
        def _safe_int(v):
            try: return int(round(float(v))) if v is not None else None
            except (TypeError, ValueError): return None
        rows.append({
            'doc_id':           d.id,
            'seller_id':        data.get('sellerId', ''),
            'year':             int(data.get('year', 0) or 0),
            'month':            int(data.get('month', -1)),  # 0-11
            'target_ars':       target,
            'target_reel_ars':   _safe_num(by_fam.get('REEL')),
            'target_canas_ars':  _safe_num(by_fam.get('CANAS')),
            'target_lineas_ars': _safe_num(by_fam.get('LINEAS')),
            'target_visitas':   _safe_int(data.get('targetVisitas')),
            # v1487 §85: parse_firestore_date tolera Timestamp + string ISO.
            'updated_at':       parse_firestore_date(updated_at),
            'updated_by':       data.get('updatedBy', ''),
            'updated_by_email': data.get('updatedByEmail', ''),
            '_sync_timestamp':  sync_ts,
        })
    log(f'[TARGETS] {len(rows)} rows validas (target > 0)')
    return rows


def sync_vdi_target_altas_from_firestore(db: firestore.Client, sync_ts: str) -> list:
    """v1557 (2026-11-18): lee coleccion `vdi_target_altas` de Firestore.
    Shape del doc (ver index.html:_taSave):
      vendor       STRING    vendorKey uppercase con espacios ("SANTIAGO ESTEBAN")
      month        STRING    'YYYY-MM'
      altaFsIds    ARRAY     IDs Firestore de clientes marcados como alta
      updatedAt    STRING    ISO
      updatedBy    STRING    email

    Doc ID: {VENDOR_SIN_ESPACIOS}_{YYYYMM} (ej. SANTIAGO_ESTEBAN_202611).

    Pensado para la tabla "Target - Altas De Cuentas por VDI" del Power BI
    (hoja "Desempeno Vendedores"). La vista BQ `v_altas_marcadas_por_mes_vendedor`
    agrega por (vendor, month) y expone cantidad_altas = ARRAY_LENGTH(altaFsIds).
    """
    log('[VDI_TARGET_ALTAS] leyendo coleccion vdi_target_altas de Firestore...')
    rows = []
    for d in db.collection('vdi_target_altas').stream():
        data = d.to_dict() or {}
        vendor = str(data.get('vendor', '') or '').strip()
        month = str(data.get('month', '') or '').strip()
        if not vendor or not month:
            continue
        alta_ids = data.get('altaFsIds') or []
        if not isinstance(alta_ids, list):
            alta_ids = []
        # Compute month_date (primer dia del mes) para que Power BI pueda filtrar
        # por rango de fecha en lugar de string.
        month_date = None
        try:
            y, m = month.split('-')
            month_date = date(int(y), int(m), 1).isoformat()
        except Exception:
            pass
        rows.append({
            'doc_id':         d.id,
            'vendor':         vendor,
            'month':          month,
            'month_date':     month_date,
            'cantidad_altas': int(len(alta_ids)),
            'alta_fs_ids':    [str(x) for x in alta_ids if x],
            # v1487 §85: parse_firestore_date tolera Timestamp + string ISO.
            'updated_at':     parse_firestore_date(data.get('updatedAt')),
            'updated_by':     str(data.get('updatedBy', '') or ''),
            '_sync_timestamp': sync_ts,
        })
    log(f'[VDI_TARGET_ALTAS] {len(rows)} rows (vendor+mes con altas marcadas)')
    return rows


def sync_waitlist_from_firestore(db: firestore.Client, sync_ts: str) -> list:
    """v997 (2026-09-18): lee coleccion `revision_waitlist` de Firestore y
    aplana cada doc x item a rows individuales para BQ.

    Un doc waitlist tiene:
      clientName, clientProvince, clientLocality, clientCardCode
      vendorAssigned (default vendor override), ownerUid, ownerEmail,
      ownerDisplayName, ownerVendor (vendor key del VDE que cargo), orderNumber
      source ('crear-manual' | 'revision-excel' | 'volver-a-espera')
      fromPedidoFsId, fromPedidoMonth  (si vino de pedido revertido)
      items: [{ code, desc, qty, firstStockTotal, firstBackorder, firstDisponible }]
      deliveryMethod, deliveryDetails (opcional)
      sourceExcelPath, sourceExcelName (v848+, opcional)
      createdAt, updatedAt

    Regla de negocio: Lista de Espera NO compromete stock (v974). Los items
    solo estiman lo que va a entrar a SAP CUANDO el VDE confirme. La vista
    v_waitlist_disponible_ars joinea con v_inventario para computar
    disponible_ahora = LEAST(item.qty, stock_actual) × price_pesca_ars.

    WRITE_TRUNCATE + truncate_on_empty=True: si Pablo/VDE vacia la lista, la
    vista debe reflejar 0, no seguir mostrando docs zombie.
    """
    log('[WAITLIST] leyendo coleccion revision_waitlist de Firestore...')
    rows = []
    docs_count = 0
    items_count = 0
    for d in db.collection('revision_waitlist').stream():
        data = d.to_dict() or {}
        docs_count += 1
        items = data.get('items') or []
        if not isinstance(items, list) or not items:
            continue
        # Metadata compartida por todas las rows de este waitlist doc.
        client_name = (data.get('clientName') or '').strip()
        client_province = (data.get('clientProvince') or '').strip()
        client_locality = (data.get('clientLocality') or '').strip()
        client_card_code = (data.get('clientCardCode') or '').strip()
        owner_uid = data.get('ownerUid') or ''
        owner_email = data.get('ownerEmail') or ''
        owner_display_name = data.get('ownerDisplayName') or ''
        owner_vendor = (data.get('ownerVendor') or '').strip()
        vendor_assigned = (data.get('vendorAssigned') or '').strip()
        source = (data.get('source') or '').strip() or 'unknown'
        from_pedido_fs_id = data.get('fromPedidoFsId') or ''
        from_pedido_month = data.get('fromPedidoMonth') or ''
        delivery_method = (data.get('deliveryMethod') or '').strip()
        source_excel_path = data.get('sourceExcelPath') or ''
        source_excel_name = data.get('sourceExcelName') or ''
        try:
            order_number = int(data.get('orderNumber') or 0)
        except (TypeError, ValueError):
            order_number = 0
        created_at = data.get('createdAt')
        updated_at = data.get('updatedAt')
        for idx, it in enumerate(items):
            if not isinstance(it, dict):
                continue
            code = (it.get('code') or '').strip()
            if not code:
                continue
            try:
                qty = float(it.get('qty') or 0)
            except (TypeError, ValueError):
                qty = 0.0
            if qty <= 0:
                continue
            def _safe_num(v):
                try:
                    return float(v) if v is not None else None
                except (TypeError, ValueError):
                    return None
            items_count += 1
            rows.append({
                'doc_id':              d.id,
                'item_index':          idx,
                'client_name':         client_name,
                'client_province':     client_province,
                'client_locality':     client_locality,
                'client_card_code':    client_card_code,
                'owner_uid':           owner_uid,
                'owner_email':         owner_email,
                'owner_display_name':  owner_display_name,
                'owner_vendor':        owner_vendor,
                'vendor_assigned':     vendor_assigned,
                'order_number':        order_number,
                'source':              source,
                'from_pedido_fs_id':   from_pedido_fs_id,
                'from_pedido_month':   from_pedido_month,
                'delivery_method':     delivery_method,
                'source_excel_path':   source_excel_path,
                'source_excel_name':   source_excel_name,
                'item_code':           code,
                'item_desc':           (it.get('desc') or '').strip(),
                'item_qty':            qty,
                'first_stock_total':   _safe_num(it.get('firstStockTotal')),
                'first_backorder':     _safe_num(it.get('firstBackorder')),
                'first_disponible':    _safe_num(it.get('firstDisponible')),
                # v1487 §85 BUG FIX: parse_firestore_date tolera string ISO.
                # Causa raíz 2026-10-26 00:05: PR #1185 §57 (2026-10-23)
                # commit-pedido-core.js:1157 escribe updatedAt como string ISO
                # al marcar waitlist consumed. Sync BQ asumía Timestamp.
                'created_at':          parse_firestore_date(created_at),
                'updated_at':          parse_firestore_date(updated_at),
                '_sync_timestamp':     sync_ts,
            })
    log(f'[WAITLIST] {docs_count} docs -> {items_count} items (rows con qty > 0)')
    return rows


def sync_campaigns_from_firestore(db: firestore.Client, sync_ts: str) -> list:
    """v367+: lee la coleccion `campaigns` de Firestore y aplana a rows para BQ.
    Fields cargados por la app (ver src/domains/campanias.js: crearCampania):
      name              STRING   (nombre, requerido)
      familia           STRING   (ej: 'REELS', 'CANAS')
      subfamilia        STRING
      skus              ARRAY    (ItemCodes incluidos, ej ['REEL4000',...])
      filterType        STRING   ('sku' hoy, extensible)
      filterValues      ARRAY    (copia de skus)
      targetType        STRING   ('units' | 'money')
      targetAmount      NUMBER
      startDate         DATE ISO ('2026-07-30')
      endDate           DATE ISO ('2026-08-29')
      scope             STRING   ('all' | 'province' | 'vendor')
      scopeValues       ARRAY    (provincias o vendor keys si scope != 'all')
      createdBy         STRING   (uid)
      createdByEmail    STRING
      createdAt         TS
      archivedManually  BOOL     (finalizada antes de endDate)
      archivedAt        TS
      archivedBy        STRING

    Serializamos skus y scope_values como STRING JSON (usar JSON_EXTRACT_ARRAY
    en la vista v_campanias_progreso). BQ ARRAY nested tira problemas con
    autodetect + UNNEST cross-view; string JSON es mas robusto y compatible
    con el patron que ya usan sap_invoices_raw.lines_json.
    WRITE_TRUNCATE cada sync: dedup por construccion."""
    log('[CAMPAIGNS] leyendo coleccion campaigns de Firestore...')
    rows = []
    for d in db.collection('campaigns').stream():
        data = d.to_dict() or {}
        name = (data.get('name') or '').strip()
        if not name:
            log(f'[CAMPAIGNS] skip {d.id}: name vacio')
            continue
        try:
            target_amount = float(data.get('targetAmount', 0) or 0)
        except (TypeError, ValueError):
            log(f'[CAMPAIGNS] skip {d.id}: targetAmount invalido ({data.get("targetAmount")!r})')
            continue
        if target_amount <= 0:
            log(f'[CAMPAIGNS] skip {d.id}: targetAmount <= 0')
            continue
        target_type = (data.get('targetType') or 'money').lower()
        if target_type not in ('units', 'money'):
            target_type = 'money'
        scope = (data.get('scope') or 'all').lower()
        if scope not in ('all', 'province', 'vendor'):
            scope = 'all'
        skus_list = data.get('skus') or []
        if not isinstance(skus_list, list):
            skus_list = []
        scope_vals = data.get('scopeValues') or []
        if not isinstance(scope_vals, list):
            scope_vals = []
        created_at = data.get('createdAt')
        archived_at = data.get('archivedAt')
        rows.append({
            'campaign_id':      d.id,
            'name':             name,
            'familia':          (data.get('familia') or '').strip(),
            'subfamilia':       (data.get('subfamilia') or '').strip(),
            'skus_json':        json.dumps([str(s) for s in skus_list if s]),
            'skus_count':       len([s for s in skus_list if s]),
            'target_type':      target_type,
            'target_amount':    target_amount,
            'start_date':       data.get('startDate') or None,   # ISO 'YYYY-MM-DD'
            'end_date':         data.get('endDate') or None,
            'scope':            scope,
            'scope_values_json': json.dumps([str(v) for v in scope_vals if v]),
            'created_by':       data.get('createdBy', ''),
            'created_by_email': data.get('createdByEmail', ''),
            # v1487 §85: unificado via parse_firestore_date (reemplaza fallback
            # inline v1352 que ya hacía lo mismo pero duplicado).
            'created_at':       parse_firestore_date(created_at),
            'archived':         bool(data.get('archivedManually')),
            'archived_at':      parse_firestore_date(archived_at),
            'archived_by':      data.get('archivedBy', ''),
            '_sync_timestamp':  sync_ts,
        })
    log(f'[CAMPAIGNS] {len(rows)} campanias validas (name + targetAmount > 0)')
    return rows


def _resumenes_sin_ventas(guardados: dict, escritos: set, anio: int, mes: int) -> list:
    """Ids de sap_snapshot de meses cerrados del año que ya no tienen ventas.

    Pasa cuando los clientes de un vendedor se reasignan: el resumen viejo
    quedaba para siempre y el tablero contaba esas ventas dos veces. El mes en
    curso lo cuida resumenVentasCF, que corre en paralelo.
    """
    return sorted(
        doc_id for doc_id, d in guardados.items()
        if doc_id not in escritos
        and d.get('anio') == anio and (d.get('mes') or 0) < mes
        and any(d.get(k) for k in ('importeLineasArsNeto', 'facturadoArsNeto', 'unidadesNeto'))
    )


def sync_dashboard_snapshot_to_firestore(bq_client: bigquery.Client,
                                          db: firestore.Client,
                                          dry_run: bool = False) -> int:
    """v367+ (2026-07-30): agrega los KPIs de v_facturas_sap + v_ventas_lineas
    por (vendedor, año, mes) y los escribe a Firestore `sap_snapshot/{doc_id}`
    para que el Dashboard de la app pueda mostrar facturado real SAP + unidades
    + % cumplimiento vs target, en linea con el TABLERO SAR de Power BI.

    Doc ID canonico: {vendorKey_normalizado}_{YYYY}_{MM}, ej
    'GONZALO_DE_LA_ROSA_2026_07'. Convencion identica a la de targets_raw
    para que la app pueda cruzar sap_snapshot con targets en el cliente.

    Solo agrega vendedores donde `assigned_vendor` de client_applications no
    sea NULL (los vendedores pesca reales de la app: GONZALO DE LA ROSA,
    FEDERICO CASTELANELLI, MAURICIO GIL, IOANNIS PALKOUDAKIS, SANTIAGO ESTEBAN,
    MARTIN BOIERO retirado 2026-09-09 que se mantiene para historicos).
    2026-09-11 (Diego): PACHI removido — no es empleado Shimano, la cartera
    ex-MARTIN se asigna oficialmente a SANTIAGO ESTEBAN; PACHI cubre presencial
    durante trial 3 meses (marcado con coverageBy='PACHI' en client_applications
    pero NO cuenta como assigned_vendor para targets/facturacion).
    Ignora facturas historicas de Baraldo (assigned_vendor NULL). Ventana:
    año actual completo (mes 1..12).

    Retorna la cantidad de docs escritos (util para logging).

    UI en la app: src/domains/dashboard.js lee la coleccion sap_snapshot y
    la usa en las cards MES EN CURSO y ACUMULADO ANUAL del modal Dashboard.
    """
    log('[SNAPSHOT] agregando v_facturas_sap + v_ventas_lineas por (vendor, año, mes)...')
    from datetime import date as _date
    hoy = _date.today()
    current_year = hoy.year
    # v1093 (2026-09-29): agregado porFamilia breakdown al snapshot para el
    # bloque "Desglose por familia" del Dashboard app (matches el Power BI
    # Tablero SAR). Bucket TARGET_FAMILY:
    #   REEL   = familia = 'REEL'
    #   CANAS  = familia = 'CAÑAS'   (post-fix mojibake v1087, UTF-8 correcto)
    #   LINEAS = todo lo demas (LINEAS, FG, COMBO, MONOFILAMENTO, SIN CATALOGO)
    # Este mapeo replica el bucket "LÍNEAS+ACC" del PBI (acc = accessories).
    query = f"""
    WITH fact AS (
      SELECT
        assigned_vendor,
        EXTRACT(YEAR  FROM doc_date) AS anio,
        EXTRACT(MONTH FROM doc_date) AS mes,
        SUM(doc_total)                                              AS facturado_ars_neto,
        SUM(CASE WHEN doc_kind='INVOICE'      THEN doc_total ELSE 0 END) AS facturado_ars_bruto,
        SUM(CASE WHEN doc_kind='CREDIT_NOTE'  THEN doc_total ELSE 0 END) AS ncs_ars,
        COUNTIF(doc_kind='INVOICE')                                 AS facturas_count,
        COUNTIF(doc_kind='CREDIT_NOTE')                             AS ncs_count
      FROM `app-vendedores-shimano.shimano_app.v_facturas_sap`
      WHERE assigned_vendor IS NOT NULL
        AND EXTRACT(YEAR FROM doc_date) = {current_year}
        AND COALESCE(cancelled, 'tNO') = 'tNO'
      GROUP BY assigned_vendor, anio, mes
    ),
    unid AS (
      SELECT
        assigned_vendor,
        EXTRACT(YEAR  FROM doc_date) AS anio,
        EXTRACT(MONTH FROM doc_date) AS mes,
        SUM(cantidad)                AS unidades_neto,
        SUM(importe_linea_ars)       AS importe_lineas_ars_neto
      FROM `app-vendedores-shimano.shimano_app.v_ventas_lineas`
      WHERE assigned_vendor IS NOT NULL
        AND EXTRACT(YEAR FROM doc_date) = {current_year}
      GROUP BY assigned_vendor, anio, mes
    ),
    familia_agg AS (
      SELECT
        assigned_vendor,
        EXTRACT(YEAR  FROM doc_date) AS anio,
        EXTRACT(MONTH FROM doc_date) AS mes,
        CASE
          WHEN UPPER(familia) = 'REEL'  THEN 'REEL'
          WHEN UPPER(familia) = 'CAÑAS' THEN 'CANAS'
          ELSE 'LINEAS'
        END                          AS familia_bucket,
        SUM(cantidad)                AS uds_familia,
        SUM(importe_linea_ars)       AS neto_familia
      FROM `app-vendedores-shimano.shimano_app.v_ventas_lineas`
      WHERE assigned_vendor IS NOT NULL
        AND EXTRACT(YEAR FROM doc_date) = {current_year}
      GROUP BY assigned_vendor, anio, mes, familia_bucket
    ),
    familia_pivot AS (
      SELECT
        assigned_vendor,
        anio,
        mes,
        SUM(CASE WHEN familia_bucket='REEL'   THEN neto_familia ELSE 0 END) AS reel_neto,
        SUM(CASE WHEN familia_bucket='REEL'   THEN uds_familia   ELSE 0 END) AS reel_uds,
        SUM(CASE WHEN familia_bucket='CANAS'  THEN neto_familia ELSE 0 END) AS canas_neto,
        SUM(CASE WHEN familia_bucket='CANAS'  THEN uds_familia   ELSE 0 END) AS canas_uds,
        SUM(CASE WHEN familia_bucket='LINEAS' THEN neto_familia ELSE 0 END) AS lineas_neto,
        SUM(CASE WHEN familia_bucket='LINEAS' THEN uds_familia   ELSE 0 END) AS lineas_uds
      FROM familia_agg
      GROUP BY assigned_vendor, anio, mes
    )
    SELECT
      f.assigned_vendor,
      f.anio,
      f.mes,
      f.facturado_ars_neto,
      f.facturado_ars_bruto,
      f.ncs_ars,
      f.facturas_count,
      f.ncs_count,
      COALESCE(u.unidades_neto, 0)           AS unidades_neto,
      COALESCE(u.importe_lineas_ars_neto, 0) AS importe_lineas_ars_neto,
      COALESCE(fp.reel_neto,   0)            AS reel_neto,
      COALESCE(fp.reel_uds,    0)            AS reel_uds,
      COALESCE(fp.canas_neto,  0)            AS canas_neto,
      COALESCE(fp.canas_uds,   0)            AS canas_uds,
      COALESCE(fp.lineas_neto, 0)            AS lineas_neto,
      COALESCE(fp.lineas_uds,  0)            AS lineas_uds
    FROM fact f
    LEFT JOIN unid u
      ON u.assigned_vendor = f.assigned_vendor
     AND u.anio = f.anio
     AND u.mes  = f.mes
    LEFT JOIN familia_pivot fp
      ON fp.assigned_vendor = f.assigned_vendor
     AND fp.anio = f.anio
     AND fp.mes  = f.mes
    """
    rows = list(bq_client.query(query, location=BQ_LOCATION).result())
    if not rows:
        log('[SNAPSHOT] 0 filas en la agregacion (verificar que v_facturas_sap tenga datos del año actual)')
        return 0
    if dry_run:
        log(f'[SNAPSHOT] DRY-RUN: {len(rows)} docs listos para escribir a Firestore')
        return 0
    coll = db.collection('sap_snapshot')
    batch = db.batch()
    written = 0
    escritos = set()
    for row in rows:
        d = dict(row.items())
        vendor_key = d['assigned_vendor']
        vendor_norm = vendor_key.replace(' ', '_').upper()
        doc_id = f"{vendor_norm}_{d['anio']}_{d['mes']:02d}"
        payload = {
            'vendorKey':               vendor_key,
            'anio':                    int(d['anio']),
            'mes':                     int(d['mes']),
            'facturadoArsNeto':        float(d['facturado_ars_neto'] or 0),
            'facturadoArsBruto':       float(d['facturado_ars_bruto'] or 0),
            'ncsArs':                  float(d['ncs_ars'] or 0),
            'facturasCount':           int(d['facturas_count'] or 0),
            'ncsCount':                int(d['ncs_count'] or 0),
            'unidadesNeto':            float(d['unidades_neto'] or 0),
            'importeLineasArsNeto':    float(d['importe_lineas_ars_neto'] or 0),
            # v1093 (2026-09-29): breakdown por familia para el bloque
            # "Desglose por familia" del Dashboard. Alineado con las 3 buckets
            # de targets (REEL / CANAS / LINEAS) — LINEAS incluye FG/COMBO/
            # MONOFILAMENTO/etc (equivalente al bucket "LÍNEAS+ACC" del PBI).
            'porFamilia': {
                'REEL':   {'neto': float(d['reel_neto']   or 0), 'uds': float(d['reel_uds']   or 0)},
                'CANAS':  {'neto': float(d['canas_neto']  or 0), 'uds': float(d['canas_uds']  or 0)},
                'LINEAS': {'neto': float(d['lineas_neto'] or 0), 'uds': float(d['lineas_uds'] or 0)},
            },
            'updatedAt':               firestore.SERVER_TIMESTAMP,
        }
        batch.set(coll.document(doc_id), payload)
        escritos.add(doc_id)
        written += 1
        if written % 400 == 0:
            batch.commit()
            batch = db.batch()
    if written % 400 != 0:
        batch.commit()
    guardados = {s.id: (s.to_dict() or {}) for s in coll.where('anio', '==', current_year).stream()}
    viejos = _resumenes_sin_ventas(guardados, escritos, current_year, hoy.month)
    for doc_id in viejos:
        coll.document(doc_id).set({
            'facturadoArsNeto': 0, 'facturadoArsBruto': 0, 'ncsArs': 0,
            'facturasCount': 0, 'ncsCount': 0,
            'unidadesNeto': 0, 'importeLineasArsNeto': 0,
            'porFamilia': {f: {'neto': 0, 'uds': 0} for f in ('REEL', 'CANAS', 'LINEAS')},
            'updatedAt': firestore.SERVER_TIMESTAMP,
        }, merge=True)
    if viejos:
        log(f'[SNAPSHOT] {len(viejos)} resumenes sin ventas puestos en cero')
    log(f'[SNAPSHOT] {written} docs escritos a sap_snapshot (año {current_year})')
    return written


def sync_backorder_dashboard_tables(bq_client: bigquery.Client,
                                    dry_run: bool = False,
                                    now: datetime = None) -> dict:
    """Dashboard de Ventas (2026-10-29): materializa el back order para el CF.

    v_backorder_lineas (y por lo tanto v_backorder_dashboard) recalcula todo
    el back order SAP en cada lectura y tarda 1-2 minutos; el CF del
    dashboard corta a los 60 s. Este paso guarda el resultado en tablas:

    - backorder_dashboard_actual: en CADA corrida del sync (cada 30 min).
    - backorder_reconstruido_mensual: una vez por dia (corrida >= 23:00 ART)
      o si la tabla todavia no existe. Los meses pasados casi no cambian.

    Devuelve {'actual': bool, 'reconstruido': bool} segun lo que refresco.
    """
    hecho = {'actual': False, 'reconstruido': False}
    if dry_run:
        log('[BO_DASH] dry-run: refrescaria backorder_dashboard_actual')
        return hecho
    ds = f'{BQ_PROJECT}.{BQ_DATASET}'
    bq_client.query(f"""
        CREATE OR REPLACE TABLE `{ds}.backorder_dashboard_actual` AS
        SELECT * FROM `{ds}.v_backorder_dashboard`
    """).result()
    hecho['actual'] = True
    log('[BO_DASH] backorder_dashboard_actual refrescada')

    art = timezone(timedelta(hours=-3))  # America/Argentina/Buenos_Aires (sin DST)
    now_art = (now or datetime.now(timezone.utc)).astimezone(art)
    existe = True
    try:
        bq_client.get_table(f'{ds}.backorder_reconstruido_mensual')
    except Exception:
        existe = False
    if now_art.hour >= 23 or not existe:
        bq_client.query(f"""
            CREATE OR REPLACE TABLE `{ds}.backorder_reconstruido_mensual` AS
            SELECT * FROM `{ds}.v_backorder_reconstruido_mensual`
        """).result()
        hecho['reconstruido'] = True
        log('[BO_DASH] backorder_reconstruido_mensual refrescada')
    return hecho


def sync_backorder_daily_snapshot(bq_client: bigquery.Client,
                                  dry_run: bool = False,
                                  now: datetime = None) -> int:
    """Dashboard de Ventas (2026-10-29): foto diaria del back order SAP.

    Copia v_backorder_dashboard a shimano_app.backorder_daily_snapshot con
    snapshot_date = hoy (ART). Se ejecuta UNA vez por dia: solo corre en la
    primera pasada despues de las 23:00 ART; antes devuelve 0 sin tocar BQ.
    Idempotente: borra las filas del dia y las vuelve a insertar, asi una
    segunda corrida el mismo dia reemplaza la foto en vez de duplicarla.

    Devuelve la cantidad de filas escritas (0 si se saltea o es dry_run).
    """
    art = timezone(timedelta(hours=-3))  # America/Argentina/Buenos_Aires (sin DST)
    now_art = (now or datetime.now(timezone.utc)).astimezone(art)
    if now_art.hour < 23:
        log(f'[BO_DAILY] {now_art:%H:%M} ART < 23:00, se saltea la foto diaria')
        return 0
    snap_date = now_art.date()
    if dry_run:
        log(f'[BO_DAILY] dry-run: escribiria foto del {snap_date}')
        return 0

    tabla = f'`{BQ_PROJECT}.{BQ_DATASET}.backorder_daily_snapshot`'
    # Lee la tabla materializada (sync_backorder_dashboard_tables), no la
    # vista: la vista recalcula todo el back order SAP y tarda minutos.
    vista = f'`{BQ_PROJECT}.{BQ_DATASET}.backorder_dashboard_actual`'
    params = [bigquery.ScalarQueryParameter('d', 'DATE', snap_date)]

    bq_client.query(f"""
        CREATE TABLE IF NOT EXISTS {tabla} (
          snapshot_date     DATE,
          item_code         STRING,
          card_code         STRING,
          assigned_vendor   STRING,
          provincia_cliente STRING,
          familia           STRING,
          pendiente_uds     FLOAT64,
          precio_unitario   FLOAT64,
          pendiente_ars     FLOAT64
        )
        PARTITION BY snapshot_date
    """).result()

    bq_client.query(
        f'DELETE FROM {tabla} WHERE snapshot_date = @d',
        job_config=bigquery.QueryJobConfig(query_parameters=params),
    ).result()

    job = bq_client.query(f"""
        INSERT INTO {tabla}
          (snapshot_date, item_code, card_code, assigned_vendor,
           provincia_cliente, familia, pendiente_uds, precio_unitario,
           pendiente_ars)
        SELECT @d, item_code, card_code, assigned_vendor, provincia_cliente,
               familia, pendiente_uds, precio_unitario, pendiente_ars
        FROM {vista}
    """, job_config=bigquery.QueryJobConfig(query_parameters=params))
    job.result()
    n = int(job.num_dml_affected_rows or 0)
    log(f'[BO_DAILY] {n} filas escritas en backorder_daily_snapshot ({snap_date})')
    return n


def sync_backorder_snapshot_to_firestore(bq_client: bigquery.Client,
                                          db: firestore.Client,
                                          dry_run: bool = False) -> int:
    """v398+ (2026-08-05): agrega v_backorder_lineas por vendedor y escribe
    a Firestore backorder_snapshot/{VENDOR_NORM} con {lines: [array de
    lineas SQ open sin stock]}. Alimenta la nueva tab BACKORDERS de la app:
    cuando llega mercaderia el vendedor busca por SKU y ve que clientes
    lo tenian pedido para avisarles.

    v1378 (2026-10-20): la fuente paso de v_backorder_lineas (SAP SQs
    abiertas) a v_backorder_lineas_v2 (shim de v_backorder_app, que lee
    de la coleccion `pedidos` de Firestore con state IN ('BO','ASIG')).
    Rationale: desde 2026-09-01 el backorder vive en la app, no en SAP
    (ver bigquery/backorder_app.sql). Los pedidos con state='BO' en app
    nunca se envian a SAP (son demanda sin stock) → la vista vieja los
    omitia. Reporte Mariano 2026-10-20 (SUNBASS): 3u fisicas + 12 BO
    pendientes en app, modal "Stock Asignado" mostraba 0 resultados.
    Shim preserva el shape (mismo payload a Firestore).

    Estrategia:
    - 1 doc por vendedor (~6 vendedores + '(SIN ASIGNAR)' fallback).
    - JOIN con client_applications_raw_raw_latest para obtener assignedVendor
      por cliente_code.
    - Vendedor lee solo su doc; admin/gerente/interno leen todos.
    - Firestore doc size ~50-500 KB por vendedor (dentro del limite 1MB).
    """
    log('[BACKORDER] agregando v_backorder_lineas_v2 por vendedor...')
    query = """
    WITH backorder AS (
      SELECT sku, producto, familia, subfamilia, is_pesca,
             pedido, pendiente, stock_actual, precio_unitario,
             cliente_code, cliente_nombre, cliente_ciudad,
             sq_doc_num, sq_doc_date, estado
      FROM `app-vendedores-shimano.shimano_app.v_backorder_lineas_v2`
      WHERE pendiente > 0
    ),
    cliente_vendor AS (
      SELECT
        JSON_VALUE(data, '$.cardCodeSap') AS card_code,
        ARRAY_AGG(
          IFNULL(NULLIF(JSON_VALUE(data, '$.assignedVendor'), ''), '(SIN ASIGNAR)')
          IGNORE NULLS ORDER BY document_id LIMIT 1
        )[SAFE_OFFSET(0)] AS assigned_vendor
      FROM `app-vendedores-shimano.shimano_app.client_applications_raw_raw_latest`
      WHERE JSON_VALUE(data, '$.cardCodeSap') IS NOT NULL
        AND JSON_VALUE(data, '$.cardCodeSap') != ''
      GROUP BY card_code
    )
    SELECT
      b.*,
      IFNULL(cv.assigned_vendor, '(SIN ASIGNAR)') AS assigned_vendor
    FROM backorder b
    LEFT JOIN cliente_vendor cv ON cv.card_code = b.cliente_code
    ORDER BY assigned_vendor, cliente_nombre, sku
    """
    rows = list(bq_client.query(query, location=BQ_LOCATION).result())
    if not rows:
        log('[BACKORDER] 0 filas (v_backorder_lineas vacia o pendiente<=0 en todas)')
        return 0
    # Group by vendor
    by_vendor: dict = {}
    for row in rows:
        d = dict(row.items())
        vendor = d.pop('assigned_vendor', '(SIN ASIGNAR)') or '(SIN ASIGNAR)'
        # Firestore-friendly types: convertir dates a ISO strings.
        if d.get('sq_doc_date'):
            d['sq_doc_date'] = d['sq_doc_date'].isoformat()
        # Solo lineas de PESCA (v_backorder_lineas ya trae otros items tambien
        # pero para la app filtramos solo pesca)
        if not d.get('is_pesca'):
            continue
        d = {
            'sku':              d.get('sku') or '',
            'producto':         d.get('producto') or '',
            'familia':          d.get('familia') or '',
            'subfamilia':       d.get('subfamilia') or '',
            'pendiente':        float(d.get('pendiente') or 0),
            'pedido':           float(d.get('pedido') or 0),
            'stockActual':      int(d.get('stock_actual') or 0),
            'precioUnitario':   float(d.get('precio_unitario') or 0),
            'clienteCode':      d.get('cliente_code') or '',
            'clienteNombre':    d.get('cliente_nombre') or '',
            'clienteCiudad':    d.get('cliente_ciudad') or '',
            'sqDocNum':         int(d.get('sq_doc_num') or 0),
            'sqDocDate':        d.get('sq_doc_date') or '',
            'estado':           d.get('estado') or '',
        }
        by_vendor.setdefault(vendor, []).append(d)
    log(f'[BACKORDER] {sum(len(v) for v in by_vendor.values())} lineas pesca en {len(by_vendor)} vendedores')
    if dry_run:
        for v, lines in by_vendor.items():
            log(f'  DRY-RUN {v}: {len(lines)} lineas')
        return 0
    coll = db.collection('backorder_snapshot')
    written = 0
    for vendor, lines in by_vendor.items():
        vendor_norm = vendor.replace(' ', '_').replace('(', '').replace(')', '').upper()
        payload = {
            'vendorKey': vendor,
            'linesCount': len(lines),
            'lines': lines,
            'updatedAt': firestore.SERVER_TIMESTAMP,
        }
        coll.document(vendor_norm).set(payload)
        written += 1
    # Cleanup: borrar docs de vendedores que ya no tienen backorder.
    existing_ids = {vendor.replace(' ', '_').replace('(', '').replace(')', '').upper()
                     for vendor in by_vendor.keys()}
    for doc in coll.stream():
        if doc.id not in existing_ids:
            doc.reference.delete()
            log(f'[BACKORDER] cleanup: borrado doc {doc.id} (sin backorder)')
    log(f'[BACKORDER] {written} docs escritos a backorder_snapshot')
    return written


def _sanitize_sku_doc_id(sku: str) -> str:
    """Firestore doc IDs no toleran '/', '.', '..'. Los SKUs SAP suelen ser
    alfanumericos limpios pero por defensividad sanitizamos igual. Prefix
    'SKU_' evita colisiones con otros patterns de doc id + facilita debug."""
    s = str(sku or '').strip().upper()
    for ch in ('/', '.', '\\', '#', '?', '[', ']', '*'):
        s = s.replace(ch, '_')
    return f'SKU_{s[:1400]}'


def sync_sku_ventas_snapshot_to_firestore(bq_client: bigquery.Client,
                                            db: firestore.Client,
                                            dry_run: bool = False) -> int:
    """v42x+ (2026-08-06): agrega v_ventas_lineas por (item_code, año, mes)
    para los ultimos 13 meses y escribe a Firestore
    `sku_ventas_snapshot/SKU_{item_code_saneado}` con la estructura:

      {
        sku:        'REEL4000FI',
        itemName:   'STELLA 4000 FI',
        familia:    'CARRETES',
        subfamilia: 'STELLA',
        meses: {
          '2025-08': {qty: 20.0, ars: 500000.0},
          '2025-09': {qty: 15.0, ars: 375000.0},
          ...
          '2026-08': {qty:  5.0, ars: 125000.0}
        },
        updatedAt: SERVER_TIMESTAMP
      }

    Alimenta el modal FORECAST (admin-only) que compara ventas historicas
    vs Sales Plan cargado por el user + politica de inventario. El unico
    lector desde el frontend es src/domains/forecast.js.

    Diseño:
      - 1 doc por SKU con array de meses adentro (~755 docs total para
        grupo PESCA activo). Reduce reads del frontend (1 bulk get vs
        755 x 13 = ~10k docs).
      - Ventana de 13 meses para cubrir 12 completos + parcial del actual
        (ej: en agosto, incluye agosto pasado como mes 13).
      - familia/subfamilia usan ANY_VALUE — asumen invariancia por SKU
        (si hay cambios de master, queda una arbitraria; aceptable).

    Retorna cantidad de docs escritos.
    """
    log('[SKU_VENTAS] agregando v_ventas_lineas por (sku, año, mes) - ventana 13m...')
    query = """
    WITH lineas_13m AS (
      SELECT
        item_code,
        item_name_catalogo,
        familia,
        subfamilia,
        EXTRACT(YEAR  FROM doc_date) AS anio,
        EXTRACT(MONTH FROM doc_date) AS mes,
        cantidad,
        importe_linea_ars
      FROM `app-vendedores-shimano.shimano_app.v_ventas_lineas`
      WHERE doc_date >= DATE_SUB(CURRENT_DATE('America/Argentina/Buenos_Aires'), INTERVAL 13 MONTH)
        AND item_code IS NOT NULL
        AND item_code != ''
    ),
    por_sku_mes AS (
      SELECT
        item_code,
        ANY_VALUE(item_name_catalogo) AS item_name,
        ANY_VALUE(familia)            AS familia,
        ANY_VALUE(subfamilia)         AS subfamilia,
        anio,
        mes,
        SUM(cantidad)                 AS cantidad_neta,
        SUM(importe_linea_ars)        AS importe_ars_neto
      FROM lineas_13m
      GROUP BY item_code, anio, mes
    )
    SELECT
      item_code,
      ANY_VALUE(item_name)   AS item_name,
      ANY_VALUE(familia)     AS familia,
      ANY_VALUE(subfamilia)  AS subfamilia,
      ARRAY_AGG(STRUCT(anio, mes, cantidad_neta, importe_ars_neto)) AS meses_arr
    FROM por_sku_mes
    GROUP BY item_code
    """
    rows = list(bq_client.query(query, location=BQ_LOCATION).result())
    if not rows:
        log('[SKU_VENTAS] 0 SKUs con ventas en los ultimos 13 meses (verificar v_ventas_lineas)')
        return 0
    if dry_run:
        log(f'[SKU_VENTAS] DRY-RUN: {len(rows)} SKUs listos para escribir a Firestore')
        return 0

    coll = db.collection('sku_ventas_snapshot')
    batch = db.batch()
    written = 0
    seen_ids = set()
    for row in rows:
        d = dict(row.items())
        sku_original = str(d['item_code'] or '').strip()
        if not sku_original:
            continue
        doc_id = _sanitize_sku_doc_id(sku_original)
        seen_ids.add(doc_id)
        meses = {}
        for m in (d.get('meses_arr') or []):
            key = f"{int(m['anio']):04d}-{int(m['mes']):02d}"
            meses[key] = {
                'qty': float(m['cantidad_neta'] or 0),
                'ars': float(m['importe_ars_neto'] or 0),
            }
        payload = {
            'sku':        sku_original,
            'itemName':   d.get('item_name') or '',
            'familia':    d.get('familia') or '',
            'subfamilia': d.get('subfamilia') or '',
            'meses':      meses,
            'updatedAt':  firestore.SERVER_TIMESTAMP,
        }
        batch.set(coll.document(doc_id), payload)
        written += 1
        if written % 400 == 0:
            batch.commit()
            batch = db.batch()
    if written % 400 != 0:
        batch.commit()

    # Cleanup: borrar docs de SKUs que ya no tienen ventas en los ultimos 13m
    # (evita mostrar en FORECAST SKUs muertos con doc stale de hace >1 año).
    deleted = 0
    for doc in coll.stream():
        if doc.id not in seen_ids:
            doc.reference.delete()
            deleted += 1
    log(f'[SKU_VENTAS] {written} docs escritos, {deleted} docs stale eliminados')
    return written


def sync_campania_snapshot_to_firestore(bq_client: bigquery.Client,
                                          db: firestore.Client,
                                          dry_run: bool = False) -> int:
    """v532+ (2026-08-18): agrega v_campanias_progreso a Firestore
    `campania_snapshot/{campaign_id}` para que el Dashboard app muestre
    facturado REAL SAP en la card 'Campanias activas' (antes usaba
    globalPedidos que da $0 porque los pedidos van directo a SAP).

    Match 1:1 con lo que Power BI ve en la hoja CAMPANIAS del TABLERO SAR.

    Payload:
      {
        campaignId, name, familia, subfamilia,
        realizadoQty, realizadoArs,
        lineasFacturadas, pctCumplimiento,
        targetType, targetAmount,
        startDate, endDate, activa,
        updatedAt
      }
    """
    log('[CAMPANIA_SNAP] agregando v_campanias_progreso a Firestore campania_snapshot...')
    query = """
    SELECT
      campaign_id,
      name,
      familia,
      subfamilia,
      target_type,
      target_amount,
      start_date,
      end_date,
      realizado_qty,
      realizado_ars,
      lineas_facturadas,
      pct_cumplimiento,
      activa
    FROM `app-vendedores-shimano.shimano_app.v_campanias_progreso`
    """
    rows = list(bq_client.query(query, location=BQ_LOCATION).result())
    if not rows:
        log('[CAMPANIA_SNAP] 0 campanias en v_campanias_progreso')
        return 0
    if dry_run:
        log(f'[CAMPANIA_SNAP] DRY-RUN: {len(rows)} campanias listas para escribir')
        return 0

    # v635 (2026-08-25): tambien fetchear v_campanias_ventas_detalle agregado
    # por (campaign_id, item_code, card_code, card_name) para popular el chart
    # de Graficos en el modal Campanas Activas. Cada campaign_snapshot doc
    # incluye array 'detalle' con {sku, cardCode, tienda, cantidad, importe}.
    # v643 (2026-08-26): BYPASSAR el scope filter de v_campanias_ventas_detalle
    # (que solo incluye ventas de vendors en scope_values). Bug reportado:
    # PowerBI "Top 10 productos" chart no aplica scope y muestra 87u de
    # CATC3000HGFE (incluye COSTILLA cliente de Santi VDI). Mi sync mostraba
    # solo 60u porque Santi no estaba en scope_values (campanias suelen ser
    # scope=vendor con solo VDEs).
    #
    # Solucion: query directo a v_ventas_lineas JOIN campaigns_raw solo por
    # SKU + fecha, ignorando scope. Asi el chart Graficos muestra TODAS las
    # ventas del SKU en el rango (matchea PowerBI sin filtro vendor).
    # Los totales de la campana (realizadoQty/realizadoArs) siguen usando
    # v_campanias_progreso que respeta scope (para no inflar cumplimiento).
    # v649 (2026-08-26): agregar provincia + localidad (bp.city) para el Excel
    # export del modal Graficos. LEFT JOIN a sap_bp_raw para localidad — best
    # effort, si el BP no tiene MailCity queda null.
    detalle_query = """
    WITH c AS (
      SELECT
        campaign_id, start_date, end_date,
        ARRAY(SELECT JSON_EXTRACT_SCALAR(sku) FROM UNNEST(JSON_EXTRACT_ARRAY(skus_json)) sku) AS skus
      FROM `app-vendedores-shimano.shimano_app.campaigns_raw`
      WHERE JSON_EXTRACT_ARRAY(skus_json) IS NOT NULL
    )
    SELECT
      c.campaign_id                      AS campaign_id,
      v.item_code                        AS item_code,
      v.card_code                        AS card_code,
      v.card_name                        AS card_name,
      MAX(v.assigned_vendor)             AS vendor,
      MAX(v.provincia_cliente)           AS provincia,
      MAX(bp.city)                       AS localidad,
      SUM(v.cantidad)                    AS cantidad,
      SUM(v.importe_linea_ars)           AS importe_ars
    FROM c
    JOIN `app-vendedores-shimano.shimano_app.v_ventas_lineas` v
      ON v.item_code IN UNNEST(c.skus)
     AND v.doc_date BETWEEN c.start_date AND c.end_date
    LEFT JOIN `app-vendedores-shimano.shimano_app.sap_bp_raw` bp
      ON bp.card_code = v.card_code
    WHERE v.is_pesca = TRUE
    GROUP BY c.campaign_id, v.item_code, v.card_code, v.card_name
    ORDER BY c.campaign_id, cantidad DESC
    """
    detalle_rows = list(bq_client.query(detalle_query, location=BQ_LOCATION).result())
    detalle_by_cid = {}
    for row in detalle_rows:
        d = dict(row.items())
        cid = str(d['campaign_id'] or '').strip()
        if not cid:
            continue
        if cid not in detalle_by_cid:
            detalle_by_cid[cid] = []
        detalle_by_cid[cid].append({
            'sku': str(d.get('item_code') or ''),
            'cardCode': str(d.get('card_code') or ''),
            'tienda': str(d.get('card_name') or ''),
            'vendor': str(d.get('vendor') or ''),
            'provincia': str(d.get('provincia') or ''),
            'localidad': str(d.get('localidad') or ''),
            'cantidad': float(d.get('cantidad') or 0),
            'importeArs': float(d.get('importe_ars') or 0),
        })
    log(f'[CAMPANIA_SNAP] detalle: {sum(len(v) for v in detalle_by_cid.values())} lineas en {len(detalle_by_cid)} campanias')

    coll = db.collection('campania_snapshot')
    batch = db.batch()
    written = 0
    seen_ids = set()
    for row in rows:
        d = dict(row.items())
        cid = str(d['campaign_id'] or '').strip()
        if not cid:
            continue
        seen_ids.add(cid)
        payload = {
            'campaignId':       cid,
            'name':             d.get('name') or '',
            'familia':          d.get('familia') or '',
            'subfamilia':       d.get('subfamilia') or '',
            'targetType':       d.get('target_type') or '',
            'targetAmount':     float(d.get('target_amount') or 0),
            'startDate':        str(d.get('start_date') or ''),
            'endDate':          str(d.get('end_date') or ''),
            'realizadoQty':     float(d.get('realizado_qty') or 0),
            'realizadoArs':     float(d.get('realizado_ars') or 0),
            'lineasFacturadas': int(d.get('lineas_facturadas') or 0),
            'pctCumplimiento':  float(d.get('pct_cumplimiento') or 0) if d.get('pct_cumplimiento') is not None else None,
            'activa':           bool(d.get('activa')),
            # v635: array detalle para el modal Graficos.
            'detalle':          detalle_by_cid.get(cid, []),
            'updatedAt':        firestore.SERVER_TIMESTAMP,
        }
        batch.set(coll.document(cid), payload)
        written += 1
        if written % 400 == 0:
            batch.commit()
            batch = db.batch()
    if written % 400 != 0:
        batch.commit()

    deleted = 0
    for doc in coll.stream():
        if doc.id not in seen_ids:
            doc.reference.delete()
            deleted += 1
    log(f'[CAMPANIA_SNAP] {written} docs escritos, {deleted} docs stale eliminados')
    return written


def sync_pedido_estados_to_firestore(bq_client: bigquery.Client,
                                       db: firestore.Client,
                                       dry_run: bool = False) -> int:
    """v378+ (2026-08-02): para cada pedido de Firestore con transferidoSAP.docNum,
    deriva el estado macro del flujo SAP (SQ open -> SO -> DN -> Invoice -> Cobrada)
    y escribe `sapEstado` + `sapEstadoDetalles` + `sapEstadoUpdatedAt` de vuelta
    al doc de Firestore. El vendedor ve un badge en la card CONFIRMADOS con
    el estado actual sin tener que preguntarle al admin.

    Estados (v505 agrego REMITIDO, 2026-08-13):
      - OFERTA_VENTA       SQ abierta (bost_Open), sin SO copiada aun.
      - ORDEN_VENTA        SO creada a partir de la SQ, sin DN ni factura aun.
      - REMITIDO           DeliveryNote creada, sin Invoice aun.
      - FACTURADO          Invoice creada, paid_to_date = 0.
      - COBRADO_PARCIAL    Invoice con 0 < paid_to_date < doc_total.
      - COBRADO_COMPLETO   Invoice con paid_to_date >= doc_total.
      - CERRADO            SQ cancelada (tYES) o cerrada (bost_Close) sin llegar a SO.

    Link entre docs (SAP convention):
      - SO -> SQ:      Order.DocumentLines[].BaseType='17' + BaseEntry=<SQ.DocEntry>
      - Invoice -> SO: Invoice.DocumentLines[].BaseType='17' + BaseEntry=<SO.DocEntry>
        (En SL de SAP B1, BaseType='17' referencia tanto SQ como SO segun el
        contexto del documento padre; el destino discrimina por el tipo de doc.)

    Retorna cantidad de docs de pedidos actualizados.
    """
    log('[PEDIDO_ESTADO] agregando SQ->SO->Invoice->Cobrado y linkeando a pedidos Firestore...')
    # Query BQ: para cada SQ, deriva el estado macro leyendo lines_json de
    # sap_orders_raw y sap_invoices_raw. Filtramos SQ del ultimo año para
    # bajar el volumen (los pedidos historicos ya no interesan al vendedor).
    query = """
    WITH sq_base AS (
      SELECT
        doc_entry              AS sq_doc_entry,
        doc_num                AS sq_doc_num,
        document_status        AS sq_status,
        cancelled              AS sq_cancelled,
        doc_date               AS sq_doc_date
      FROM `app-vendedores-shimano.shimano_app.sap_quotations_raw`
      WHERE doc_date >= DATE_SUB(CURRENT_DATE(), INTERVAL 365 DAY)
    ),
    -- Para cada SO, extraer todos los BaseEntry (SQ DocEntry) que copio.
    -- Una SO puede referenciar N SQs distintas (parcial fulfillment).
    -- v505 fix (2026-08-13): BaseType='23' (Quotation), NO '17' (SO).
    -- El bug historico dejaba TODAS las SO sin match contra su SQ padre ->
    -- todos los pedidos aparecian como OFERTA_VENTA aunque hubiesen sido
    -- convertidos a SO/DN/Invoice. Verificado con BQ: sap_orders_raw
    -- lines_json.BaseType = '23' en 100% de los casos con BaseEntry.
    so_to_sq AS (
      SELECT DISTINCT
        o.doc_entry            AS so_doc_entry,
        o.doc_num              AS so_doc_num,
        o.document_status      AS so_status,
        o.cancelled            AS so_cancelled,
        SAFE_CAST(JSON_VALUE(ln, '$.BaseEntry') AS INT64) AS sq_doc_entry
      FROM `app-vendedores-shimano.shimano_app.sap_orders_raw` o,
           UNNEST(JSON_QUERY_ARRAY(o.lines_json)) ln
      WHERE JSON_VALUE(ln, '$.BaseType') = '23'  -- Quotation
        AND JSON_VALUE(ln, '$.BaseEntry') IS NOT NULL
        AND COALESCE(o.cancelled, 'tNO') = 'tNO'
    ),
    -- v505/v506 (2026-08-13): DeliveryNote -> SO por 2 caminos posibles.
    -- En Shimano el flujo dominante es SO -> Invoice -> DN (DN.BaseType=13
    -- referencia Invoice), NO el clasico SO -> DN paralelo. Verificado en BQ:
    -- BaseType=13 -> 62816 rows, BaseType=17 -> 3872, BaseType=23 -> 61.
    -- Camino 1: DN.BaseType=17 -> SO directa (SO -> DN paralelo).
    -- Camino 2: DN.BaseType=13 -> Invoice -> SO (flujo dominante Shimano).
    dn_to_so AS (
      -- Camino 1: DN referencia SO directamente.
      SELECT DISTINCT
        d.doc_entry            AS dn_doc_entry,
        d.doc_num              AS dn_doc_num,
        d.document_status      AS dn_status,
        SAFE_CAST(JSON_VALUE(ln, '$.BaseEntry') AS INT64) AS so_doc_entry
      FROM `app-vendedores-shimano.shimano_app.sap_deliveries_raw` d,
           UNNEST(JSON_QUERY_ARRAY(d.lines_json)) ln
      WHERE JSON_VALUE(ln, '$.BaseType') = '17'
        AND JSON_VALUE(ln, '$.BaseEntry') IS NOT NULL
        AND COALESCE(d.cancelled, 'tNO') = 'tNO'
      UNION DISTINCT
      -- Camino 2: DN referencia Invoice; Invoice referencia SO.
      SELECT DISTINCT
        d.doc_entry            AS dn_doc_entry,
        d.doc_num              AS dn_doc_num,
        d.document_status      AS dn_status,
        i_so.so_doc_entry
      FROM `app-vendedores-shimano.shimano_app.sap_deliveries_raw` d,
           UNNEST(JSON_QUERY_ARRAY(d.lines_json)) ln
      INNER JOIN (
        SELECT
          i.doc_entry AS inv_doc_entry,
          SAFE_CAST(JSON_VALUE(iln, '$.BaseEntry') AS INT64) AS so_doc_entry
        FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw` i,
             UNNEST(JSON_QUERY_ARRAY(i.lines_json)) iln
        WHERE JSON_VALUE(iln, '$.BaseType') = '17'
          AND JSON_VALUE(iln, '$.BaseEntry') IS NOT NULL
          AND COALESCE(i.cancelled, 'tNO') = 'tNO'
      ) i_so
        ON i_so.inv_doc_entry = SAFE_CAST(JSON_VALUE(ln, '$.BaseEntry') AS INT64)
      WHERE JSON_VALUE(ln, '$.BaseType') = '13'  -- Invoice
        AND JSON_VALUE(ln, '$.BaseEntry') IS NOT NULL
        AND COALESCE(d.cancelled, 'tNO') = 'tNO'
    ),
    -- Para cada Invoice, extraer los BaseEntry (SO DocEntry) que factura.
    inv_to_so AS (
      SELECT DISTINCT
        i.doc_entry            AS inv_doc_entry,
        i.doc_num              AS inv_doc_num,
        i.doc_total            AS inv_doc_total,
        i.paid_to_date         AS inv_paid_to_date,
        i.document_status      AS inv_status,
        SAFE_CAST(JSON_VALUE(ln, '$.BaseEntry') AS INT64) AS so_doc_entry
      FROM `app-vendedores-shimano.shimano_app.sap_invoices_raw` i,
           UNNEST(JSON_QUERY_ARRAY(i.lines_json)) ln
      WHERE JSON_VALUE(ln, '$.BaseType') = '17'  -- SO
        AND JSON_VALUE(ln, '$.BaseEntry') IS NOT NULL
        AND COALESCE(i.cancelled, 'tNO') = 'tNO'
    ),
    -- Agregar por SQ: 1 fila por SQ, con la SO mas reciente + DN mas
    -- reciente + Invoice mas reciente. Si N SOs/DNs/Invoices, ANY_VALUE.
    sq_agg AS (
      SELECT
        sq.sq_doc_entry,
        sq.sq_doc_num,
        sq.sq_status,
        sq.sq_cancelled,
        sq.sq_doc_date,
        ANY_VALUE(so.so_doc_entry) AS so_doc_entry,
        ANY_VALUE(so.so_doc_num)   AS so_doc_num,
        ANY_VALUE(so.so_status)    AS so_status,
        ANY_VALUE(dn.dn_doc_entry) AS dn_doc_entry,
        ANY_VALUE(dn.dn_doc_num)   AS dn_doc_num,
        ANY_VALUE(dn.dn_status)    AS dn_status,
        ANY_VALUE(inv.inv_doc_entry)    AS inv_doc_entry,
        ANY_VALUE(inv.inv_doc_num)      AS inv_doc_num,
        ANY_VALUE(inv.inv_doc_total)    AS inv_doc_total,
        ANY_VALUE(inv.inv_paid_to_date) AS inv_paid_to_date,
        ANY_VALUE(inv.inv_status)       AS inv_status
      FROM sq_base sq
      LEFT JOIN so_to_sq so  ON so.sq_doc_entry  = sq.sq_doc_entry
      LEFT JOIN dn_to_so dn  ON dn.so_doc_entry  = so.so_doc_entry
      LEFT JOIN inv_to_so inv ON inv.so_doc_entry = so.so_doc_entry
      GROUP BY sq.sq_doc_entry, sq.sq_doc_num, sq.sq_status, sq.sq_cancelled, sq.sq_doc_date
    )
    SELECT
      sq_doc_entry,
      sq_doc_num,
      sq_status,
      sq_cancelled,
      so_doc_entry,
      so_doc_num,
      so_status,
      dn_doc_entry,
      dn_doc_num,
      dn_status,
      inv_doc_entry,
      inv_doc_num,
      inv_doc_total,
      inv_paid_to_date,
      inv_status,
      -- v506 (2026-08-13): REMITIDO YA NO es un estado del CASE principal.
      -- Ahora el frontend muestra REMITIDO como chip SEPARADO cuando
      -- sapEstadoDetalles.dnDocNum esta, junto al estado principal
      -- (asi ves 'FACTURADO + REMITIDO' o 'COBRADO + REMITIDO'). Motivo:
      -- en Shimano el DN se hace despues de la Invoice (BaseType=13),
      -- entonces todo pedido facturado casi siempre tiene DN.
      CASE
        WHEN inv_doc_entry IS NOT NULL
             AND COALESCE(inv_paid_to_date, 0) >= COALESCE(inv_doc_total, 0)
             AND COALESCE(inv_doc_total, 0) > 0
          THEN 'COBRADO_COMPLETO'
        WHEN inv_doc_entry IS NOT NULL
             AND COALESCE(inv_paid_to_date, 0) > 0
          THEN 'COBRADO_PARCIAL'
        WHEN inv_doc_entry IS NOT NULL
          THEN 'FACTURADO'
        WHEN so_doc_entry IS NOT NULL
          THEN 'ORDEN_VENTA'
        WHEN sq_cancelled = 'tYES' OR sq_status = 'bost_Close'
          THEN 'CERRADO'
        ELSE 'OFERTA_VENTA'
      END AS estado
    FROM sq_agg
    """
    rows = list(bq_client.query(query, location=BQ_LOCATION).result())
    if not rows:
        log('[PEDIDO_ESTADO] 0 SQ encontradas (ventana 365d) - nada que actualizar')
        return 0
    # Index por sq_doc_num para lookup rapido desde los pedidos Firestore.
    # Firestore guarda transferidoSAP.docNum como string, BQ como INT64 -
    # normalizamos a string.
    estados_by_doc_num = {}
    for row in rows:
        d = dict(row.items())
        key = str(d['sq_doc_num'])
        estados_by_doc_num[key] = {
            'estado': d['estado'],
            'sqDocEntry': int(d['sq_doc_entry']) if d['sq_doc_entry'] is not None else None,
            'sqDocNum': int(d['sq_doc_num']) if d['sq_doc_num'] is not None else None,
            'sqStatus': d['sq_status'],
            'sqCancelled': d['sq_cancelled'],
            'soDocEntry': int(d['so_doc_entry']) if d['so_doc_entry'] is not None else None,
            'soDocNum': int(d['so_doc_num']) if d['so_doc_num'] is not None else None,
            'soStatus': d['so_status'],
            # v505: Delivery Note (REMITIDO)
            'dnDocEntry': int(d['dn_doc_entry']) if d.get('dn_doc_entry') is not None else None,
            'dnDocNum': int(d['dn_doc_num']) if d.get('dn_doc_num') is not None else None,
            'dnStatus': d.get('dn_status'),
            'invoiceDocEntry': int(d['inv_doc_entry']) if d['inv_doc_entry'] is not None else None,
            'invoiceDocNum': int(d['inv_doc_num']) if d['inv_doc_num'] is not None else None,
            'invoiceTotal': float(d['inv_doc_total']) if d['inv_doc_total'] is not None else None,
            'invoicePaidToDate': float(d['inv_paid_to_date']) if d['inv_paid_to_date'] is not None else None,
            'invoiceStatus': d['inv_status'],
        }
    log(f'[PEDIDO_ESTADO] {len(estados_by_doc_num)} SQ agregadas del ultimo año')
    if dry_run:
        # Ejemplo del primer estado computado para verificar la logica.
        sample = next(iter(estados_by_doc_num.values()))
        log(f'[PEDIDO_ESTADO] DRY-RUN sample: {priv(sample)}')
        return 0
    # Ahora leemos pedidos Firestore con transferidoSAP.docNum y matcheamos.
    # No hay muchos pedidos (proyecto en transicion Baraldo->venta directa),
    # asi que un scan completo del collection es OK (<1000 docs).
    pedidos_ref = db.collection('pedidos')
    updated = 0
    unmatched = 0
    sin_cambios = 0
    batch = db.batch()
    batch_count = 0
    for doc in pedidos_ref.stream():
        data = doc.to_dict() or {}
        ts = data.get('transferidoSAP') or {}
        doc_num = ts.get('docNum')
        if not doc_num:
            continue  # pedido aun no transferido a SAP
        key = str(doc_num)
        estado_info = estados_by_doc_num.get(key)
        if not estado_info:
            unmatched += 1
            continue  # la SQ existe en el pedido pero no en BQ (fuera de ventana o vieja)
        estado = estado_info['estado']
        detalles = {k: v for k, v in estado_info.items() if k != 'estado'}
        # Reescribir un pedido igual lo vuelve a bajar en cada app abierta y
        # dispara todas las funciones que escuchan `pedidos`.
        if data.get('sapEstado') == estado and data.get('sapEstadoDetalles') == detalles:
            sin_cambios += 1
            continue
        payload = {
            'sapEstado': estado,
            'sapEstadoDetalles': detalles,
            'sapEstadoUpdatedAt': firestore.SERVER_TIMESTAMP,
        }
        batch.update(doc.reference, payload)
        batch_count += 1
        updated += 1
        if batch_count >= 400:
            batch.commit()
            batch = db.batch()
            batch_count = 0
    if batch_count > 0:
        batch.commit()
    log(f'[PEDIDO_ESTADO] {updated} pedidos Firestore actualizados con sapEstado (sin cambios: {sin_cambios}, unmatched: {unmatched})')
    return updated


def load_to_bq(bq_client: bigquery.Client, table_id: str, rows: list, entity_name: str, dry_run: bool = False):
    if not rows:
        log(f'[BQ/{entity_name}] 0 rows, nada que cargar')
        return
    if dry_run:
        log(f'[BQ/{entity_name}] DRY-RUN: {len(rows)} rows NO cargados a {table_id}')
        return
    log(f'[BQ/{entity_name}] cargando {len(rows)} rows a {table_id}...')
    job_config = bigquery.LoadJobConfig(
        write_disposition=bigquery.WriteDisposition.WRITE_TRUNCATE,
        source_format=bigquery.SourceFormat.NEWLINE_DELIMITED_JSON,
        autodetect=True,
    )
    # Si la tabla ya está particionada (mejora de velocidad 2), la carga repite
    # la misma partición; si no, queda como siempre.
    copiar_particion(job_config, tabla_destino(bq_client, table_id))
    ndjson_bytes = '\n'.join(json.dumps(r, default=str) for r in rows).encode('utf-8')
    try:
        job = bq_client.load_table_from_file(
            BytesIO(ndjson_bytes),
            table_id,
            location=BQ_LOCATION,
            job_config=job_config,
        )
        job.result()  # bloquea hasta que termine
    except Exception as e:
        log(f'[FATAL/{entity_name}] BigQuery load fallo: {e}')
        sys.exit(5)
    dest = bq_client.get_table(table_id)
    log(f'[BQ/{entity_name}] OK: {dest.num_rows} rows en la tabla despues del truncate+load')


def reemplazar_en_bq(bq_client: bigquery.Client, table_id: str, rows: list, claves: list,
                     clave: str, entity_name: str, dry_run: bool = False):
    """Modo novedades: reemplaza solo las filas de `claves`; el resto no se toca."""
    if not claves:
        log(f'[BQ/{entity_name}] sin novedades')
        return
    if dry_run:
        log(f'[BQ/{entity_name}] DRY-RUN: {len(rows)} rows de {len(claves)} documentos NO escritos')
        return
    stage = f'{table_id}_novedades_stage'
    try:
        schema = bq_client.get_table(table_id).schema
        columnas = [f.name for f in schema]
        if rows:
            ndjson = '\n'.join(
                json.dumps({c: r.get(c) for c in columnas}, default=str) for r in rows
            ).encode('utf-8')
            bq_client.load_table_from_file(
                BytesIO(ndjson), stage, location=BQ_LOCATION,
                job_config=bigquery.LoadJobConfig(
                    write_disposition=bigquery.WriteDisposition.WRITE_TRUNCATE,
                    source_format=bigquery.SourceFormat.NEWLINE_DELIMITED_JSON,
                    schema=schema,
                ),
            ).result()
        sql = bq_incremental.sql_reemplazo(table_id, stage, columnas, clave, bool(rows))
        params = [bigquery.ArrayQueryParameter('claves', 'INT64', claves)]
        for intento in range(3):
            try:
                bq_client.query(
                    sql, location=BQ_LOCATION,
                    job_config=bigquery.QueryJobConfig(query_parameters=params),
                ).result()
                break
            except Exception as e:
                # syncInvoicesBqIncrementalCF escribe facturas cada 5 minutos.
                if intento == 2 or 'concurrent' not in str(e):
                    raise
                time.sleep(10)
    except Exception as e:
        log(f'[FATAL/{entity_name}] no se pudieron escribir las novedades: {e}')
        sys.exit(5)
    log(f'[BQ/{entity_name}] OK: {len(rows)} rows de {len(claves)} documentos')


def _load_to_bq_with_schema(bq_client: bigquery.Client, table_id: str, rows: list, entity_name: str, schema: list, dry_run: bool = False, truncate_on_empty: bool = False):
    """v311+: variante de load_to_bq con schema explicito. Usar cuando hay
    columnas que pueden venir todas null en el batch (autodetect las
    dropea, tipo lo que paso con paid_to_date y con target_reel_ars).
    Fuerza las columnas del schema aunque no tengan valores todavia.

    v373+ (2026-08-02): parametro truncate_on_empty. Cuando la fuente
    (Firestore) devuelve 0 rows Y truncate_on_empty=True, la tabla en BQ
    se TRUNCATE explicito - refleja el estado actual de la fuente. Sin
    este flag (default False, comportamiento anterior), 0 rows retorna
    early y deja la tabla con el snapshot anterior.

    Casos donde truncate_on_empty=True es CORRECTO:
    - `campaigns_raw`: si Pablo borra la ultima campania activa, la vista
      v_campanias_progreso NO debe seguir mostrandola. Bug reportado
      2026-08-02: POWER PRO zombie en BQ tras delete desde la app.

    Casos donde truncate_on_empty=False es CORRECTO (default):
    - `sap_bp_raw`, `sap_items_raw`, `sap_invoices_raw`, `targets_raw`:
      0 rows casi seguro es un bug de sync SAP (SL down, fetch fallo,
      etc), NO un delete legitimo. Mejor conservar snapshot anterior
      hasta que un humano investigue - vale mas la data stale que
      la tabla vacia.
    """
    if not rows:
        if truncate_on_empty and not dry_run:
            log(f'[BQ/{entity_name}] 0 rows y truncate_on_empty=True -> TRUNCATE explicito')
            try:
                job = bq_client.query(f'TRUNCATE TABLE `{table_id}`', location=BQ_LOCATION)
                job.result()
                dest = bq_client.get_table(table_id)
                log(f'[BQ/{entity_name}] OK: tabla truncada, {dest.num_rows} rows (deberia ser 0)')
            except Exception as e:
                log(f'[FATAL/{entity_name}] BigQuery TRUNCATE fallo: {e}')
                sys.exit(5)
            return
        log(f'[BQ/{entity_name}] 0 rows, nada que cargar (tabla queda con snapshot anterior)')
        return
    if dry_run:
        log(f'[BQ/{entity_name}] DRY-RUN: {len(rows)} rows NO cargados a {table_id}')
        return
    log(f'[BQ/{entity_name}] cargando {len(rows)} rows a {table_id} (schema explicito)...')
    job_config = bigquery.LoadJobConfig(
        write_disposition=bigquery.WriteDisposition.WRITE_TRUNCATE,
        source_format=bigquery.SourceFormat.NEWLINE_DELIMITED_JSON,
        schema=schema,
    )
    ndjson_bytes = '\n'.join(json.dumps(r, default=str) for r in rows).encode('utf-8')
    try:
        job = bq_client.load_table_from_file(
            BytesIO(ndjson_bytes),
            table_id,
            location=BQ_LOCATION,
            job_config=job_config,
        )
        job.result()
    except Exception as e:
        log(f'[FATAL/{entity_name}] BigQuery load fallo: {e}')
        sys.exit(5)
    dest = bq_client.get_table(table_id)
    log(f'[BQ/{entity_name}] OK: {dest.num_rows} rows en la tabla despues del truncate+load')


def sync_vendedores_sap(cfg, session, bq_client: bigquery.Client, sync_ts: str, dry_run: bool = False) -> None:
    """Etapa 3 de la normalización: código, nombre y activo de los vendedores de SAP.

    Catálogo chico, copia completa. Va al final y no bloquea: sl_fetch_all y la
    carga cortan el proceso con sys.exit, por eso también se captura SystemExit.
    Con 0 filas queda la copia anterior.
    """
    try:
        filas = sl_fetch_all(
            cfg, session, '/b1s/v1/SalesPersons', 'SALES_PERSONS',
            select_fields=['SalesEmployeeCode', 'SalesEmployeeName', 'Active'],
        )
        _load_to_bq_with_schema(
            bq_client, BQ_TABLE_SALES_PERSONS,
            [flatten_sales_person(p, sync_ts) for p in filas], 'SALES_PERSONS',
            schema=[
                bigquery.SchemaField('sales_person_code', 'INT64'),
                bigquery.SchemaField('sales_person_name', 'STRING'),
                bigquery.SchemaField('active', 'STRING'),
                bigquery.SchemaField('_sync_timestamp', 'TIMESTAMP'),
            ],
            dry_run=dry_run,
        )
    except (Exception, SystemExit) as e:
        log(f'[SALES_PERSONS] fallo (no bloqueante): {e}')


def sync_facturacion_snapshot_to_firestore(bq_client: bigquery.Client,
                                             db: firestore.Client,
                                             dry_run: bool = False) -> int:
    """v482 (2026-08-12): agrega v_ventas_lineas por vendor + total nacional
    y escribe a Firestore facturacion_snapshot/{VENDOR_NORM} con
    {hoyArs, mesArs, anoArs, updatedAt}. Alimenta las 2 cards del
    sidebar-left (Facturacion Diaria + Cumplimiento del mes).

    Fuente = misma que PowerBI 'Facturacion Total' del usuario:
        SUM(importe_linea_ars) WHERE is_pesca = TRUE

    Escribe:
      - 1 doc por vendor (assigned_vendor de v_ventas_lineas): VENDOR_NORM.
      - 1 doc TOTAL_NACIONAL con la suma nacional (para admin/gerente scope).

    Timezone: America/Argentina/Buenos_Aires para hoy/mes/año.
    """
    log('[FACTURACION] agregando v_ventas_lineas por vendor + total nacional...')
    query = """
    WITH facts AS (
      SELECT
        COALESCE(NULLIF(assigned_vendor, ''), '(SIN ASIGNAR)') AS vendor,
        doc_date,
        importe_linea_ars
      FROM `app-vendedores-shimano.shimano_app.v_ventas_lineas`
      WHERE is_pesca = TRUE
        AND doc_date IS NOT NULL
    )
    SELECT
      vendor,
      SUM(CASE WHEN doc_date = CURRENT_DATE('America/Argentina/Buenos_Aires')
              THEN importe_linea_ars ELSE 0 END) AS hoy_ars,
      SUM(CASE WHEN doc_date >= DATE_TRUNC(CURRENT_DATE('America/Argentina/Buenos_Aires'), MONTH)
              THEN importe_linea_ars ELSE 0 END) AS mes_ars,
      SUM(CASE WHEN doc_date >= DATE_TRUNC(CURRENT_DATE('America/Argentina/Buenos_Aires'), YEAR)
              THEN importe_linea_ars ELSE 0 END) AS ano_ars
    FROM facts
    GROUP BY vendor
    """
    rows = list(bq_client.query(query, location=BQ_LOCATION).result())
    if not rows:
        log('[FACTURACION] 0 filas (v_ventas_lineas vacia?)')
        return 0

    hoy_total = 0.0
    mes_total = 0.0
    ano_total = 0.0
    per_vendor = []
    for r in rows:
        hoy = float(r.hoy_ars or 0)
        mes = float(r.mes_ars or 0)
        ano = float(r.ano_ars or 0)
        hoy_total += hoy
        mes_total += mes
        ano_total += ano
        per_vendor.append({
            'vendor': r.vendor,
            'hoyArs': hoy,
            'mesArs': mes,
            'anoArs': ano,
        })

    log(f'[FACTURACION] {len(per_vendor)} vendors procesados. '
        f'Nacional: hoy=${priv(hoy_total):,.0f} mes=${priv(mes_total):,.0f} ano=${priv(ano_total):,.0f}')

    if dry_run:
        for v in per_vendor:
            log(f'  DRY-RUN {v["vendor"]}: hoy=${priv(v["hoyArs"]):,.0f} '
                f'mes=${priv(v["mesArs"]):,.0f} ano=${priv(v["anoArs"]):,.0f}')
        log(f'  DRY-RUN TOTAL_NACIONAL: hoy=${priv(hoy_total):,.0f} '
            f'mes=${priv(mes_total):,.0f} ano=${priv(ano_total):,.0f}')
        return 0

    coll = db.collection('facturacion_snapshot')
    written = 0
    for v in per_vendor:
        vendor_norm = (v['vendor']
                       .replace(' ', '_')
                       .replace('(', '')
                       .replace(')', '')
                       .upper())
        coll.document(vendor_norm).set({
            'vendorKey': v['vendor'],
            'hoyArs': v['hoyArs'],
            'mesArs': v['mesArs'],
            'anoArs': v['anoArs'],
            'updatedAt': firestore.SERVER_TIMESTAMP,
        })
        written += 1

    # Doc TOTAL_NACIONAL nacional para admin/gerente.
    coll.document('TOTAL_NACIONAL').set({
        'vendorKey': 'TOTAL_NACIONAL',
        'hoyArs': hoy_total,
        'mesArs': mes_total,
        'anoArs': ano_total,
        'updatedAt': firestore.SERVER_TIMESTAMP,
    })
    written += 1

    # Cleanup: borrar docs de vendedores que ya no aparecen (rotacion de equipo).
    existing_ids = {(v['vendor']
                     .replace(' ', '_')
                     .replace('(', '')
                     .replace(')', '')
                     .upper()) for v in per_vendor}
    existing_ids.add('TOTAL_NACIONAL')
    for doc in coll.stream():
        if doc.id not in existing_ids:
            doc.reference.delete()
            log(f'[FACTURACION] cleanup: borrado doc {doc.id} (sin facturacion)')

    log(f'[FACTURACION] {written} docs escritos a facturacion_snapshot')
    return written


def sync_dashboard_visuales_to_firestore(bq_client: bigquery.Client,
                                           db: firestore.Client,
                                           dry_run: bool = False) -> int:
    """v641 (2026-08-26): agrega v_ventas_lineas para popular dashboard_visuales
    doc con topSkus (SUM cantidad por SKU del mes actual) + facturacionDiaria
    (running total ARS por dia del mes actual).

    Fuente = misma que PowerBI: is_pesca=TRUE, sin IVA (importe_linea_ars).

    Escribe 1 solo doc: dashboard_visuales/global con {
      mesLabel: 'YYYY-MM',
      topSkus: [{sku, nombre, familia, subfamilia, cantidad, importeArs}, ...],
      facturacionDiaria: [{fecha, importeArs, importeAcumulado}, ...],
      updatedAt
    }
    """
    log('[DASHBOARD_VIS] agregando v_ventas_lineas topSkus + facturacionDiaria...')

    # Top SKUs vendidos en el mes actual (ordenado por cantidad desc, top 30).
    top_query = """
    SELECT
      item_code                 AS sku,
      MAX(item_name_catalogo)   AS nombre,
      MAX(familia)              AS familia,
      MAX(subfamilia)           AS subfamilia,
      SUM(cantidad)             AS cantidad,
      SUM(importe_linea_ars)    AS importe_ars
    FROM `app-vendedores-shimano.shimano_app.v_ventas_lineas`
    WHERE is_pesca = TRUE
      AND doc_date IS NOT NULL
      AND doc_date >= DATE_TRUNC(CURRENT_DATE('America/Argentina/Buenos_Aires'), MONTH)
      AND doc_date <= CURRENT_DATE('America/Argentina/Buenos_Aires')
      AND item_code IS NOT NULL AND item_code <> ''
    GROUP BY item_code
    ORDER BY cantidad DESC
    LIMIT 30
    """
    top_rows = list(bq_client.query(top_query, location=BQ_LOCATION).result())
    top_skus = []
    for r in top_rows:
        d = dict(r.items())
        top_skus.append({
            'sku': str(d.get('sku') or ''),
            'nombre': str(d.get('nombre') or ''),
            'familia': str(d.get('familia') or ''),
            'subfamilia': str(d.get('subfamilia') or ''),
            'cantidad': float(d.get('cantidad') or 0),
            'importeArs': float(d.get('importe_ars') or 0),
        })

    # Facturacion diaria del mes actual (sumada por dia, luego running total en Python).
    daily_query = """
    SELECT
      doc_date                  AS fecha,
      SUM(importe_linea_ars)    AS importe_ars
    FROM `app-vendedores-shimano.shimano_app.v_ventas_lineas`
    WHERE is_pesca = TRUE
      AND doc_date IS NOT NULL
      AND doc_date >= DATE_TRUNC(CURRENT_DATE('America/Argentina/Buenos_Aires'), MONTH)
      AND doc_date <= CURRENT_DATE('America/Argentina/Buenos_Aires')
    GROUP BY doc_date
    ORDER BY doc_date
    """
    daily_rows = list(bq_client.query(daily_query, location=BQ_LOCATION).result())
    facturacion_diaria = []
    running = 0.0
    for r in daily_rows:
        d = dict(r.items())
        imp = float(d.get('importe_ars') or 0)
        running += imp
        facturacion_diaria.append({
            'fecha': str(d.get('fecha') or ''),
            'importeArs': imp,
            'importeAcumulado': running,
        })

    from datetime import datetime as _dt
    from zoneinfo import ZoneInfo as _ZI
    _now = _dt.now(_ZI('America/Argentina/Buenos_Aires'))
    mes_label = _now.strftime('%Y-%m')

    log(f'[DASHBOARD_VIS] {len(top_skus)} SKUs top + {len(facturacion_diaria)} dias facturacion. '
        f'Acumulado mes {mes_label}: ${priv(running):,.0f}')

    if dry_run:
        log('[DASHBOARD_VIS] DRY-RUN: no escribo a Firestore')
        return 0

    payload = {
        'mesLabel':          mes_label,
        'topSkus':           top_skus,
        'facturacionDiaria': facturacion_diaria,
        'updatedAt':         firestore.SERVER_TIMESTAMP,
    }
    db.collection('dashboard_visuales').document('global').set(payload)
    log('[DASHBOARD_VIS] doc dashboard_visuales/global escrito')
    return 1


# ============================================================
# Main
# ============================================================
def main():
    log('=== sync_sap_to_bigquery START ===')
    sync_ts = now_iso()
    dry_run = env_bool('DRY_RUN')
    if dry_run:
        log('[MODE] DRY-RUN: no se escribe a BigQuery')
    sl_insecure = env_bool('SL_INSECURE')
    max_docs = env_int('SL_MAX_DOCS', 0)
    novedades = os.environ.get('MODO', '').strip() == 'novedades'
    ahora = datetime.now(timezone.utc)
    log(f"[MODE] {'novedades' if novedades else 'recarga completa'}")
    history_months = env_int('HISTORY_MONTHS', DEFAULT_HISTORY_MONTHS)

    # Init clientes
    sa_data = parse_sa_json()
    db = init_firestore(sa_data)
    bq_client = init_bigquery(sa_data)
    log(f'[BQ] cliente OK, project={BQ_PROJECT}, location={BQ_LOCATION}')

    # Config SL
    cfg = get_sl_config(db)
    session = requests.Session()
    # 2026-11-19: Seidor renovo el cert Tomcat el 2026-11-17 y el server no
    # envia la raiz "Go Daddy Root CA - G2" en la cadena (manda hoja → R1v1 →
    # R1, falta G2). Python/urllib3 no puede cerrar la cadena → self-signed
    # error. Fix Node oficial (PR #1374, functions/certs/godaddy_bundle.pem)
    # agrega el bundle al trust store de Node via NODE_EXTRA_CA_CERTS. Para
    # Python usamos el mismo PEM como `verify=<path>` cuando SL_CA_BUNDLE
    # esta seteada, sino conservamos el comportamiento SL_INSECURE historico
    # (bypass total) como fallback.
    sl_ca_bundle = os.environ.get('SL_CA_BUNDLE', '').strip()
    if sl_insecure:
        session.verify = False
        import urllib3
        urllib3.disable_warnings(InsecureRequestWarning)
        log('[SL] SSL verify OFF (SL_INSECURE=true)')
    elif sl_ca_bundle:
        if not os.path.exists(sl_ca_bundle):
            log(f'[FATAL] SL_CA_BUNDLE apunta a un archivo inexistente: {sl_ca_bundle}')
            sys.exit(2)
        session.verify = sl_ca_bundle
        log(f'[SL] SSL verify usando CA bundle custom: {sl_ca_bundle}')
    else:
        session.verify = True
    sl_login(cfg, session)

    # Ventana historica
    since_dt = datetime.now(timezone.utc) - timedelta(days=history_months * 31)
    since_iso_date = since_dt.strftime('%Y-%m-%d')
    log(f'[historial] cutoff DocDate >= {since_iso_date} (ultimos {history_months} meses)')

    # === 1. Business Partners (customers)
    # Historia de campos removidos del $select por incompatibilidad con el
    # schema SL de Shimano (2026-07-08 pruebas manuales):
    #   - State1  -> HTTP 400 (movido a BPAddresses)
    #   - CreditLine -> HTTP 400 (nombre incorrecto, ver fix v2 abajo)
    #   - CurrentAccountBalance -> preventivo (no probado antes)
    #   - Notes -> preventivo (LongText a veces rompe autodetect en BQ)
    #
    # v2 (2026-09-07 — sprint cobranzas Bike): tras descubrir el schema real
    # via SL directo (script investigar-sap-sl.mjs del proyecto BIKE DASHBOARD),
    # los nombres correctos son:
    #   - CreditLimit (no CreditLine)         — limite pactado en ARS
    #   - MaxCommitment                       — techo maximo tolerable
    #   - CurrentAccountBalance               — saldo actual cta cte (calculado por SAP)
    # Confirmado responden 200 OK: 106 clientes con CreditLimit > 0 (4.4% de 2.410
    # activos), promedio $8.8M, max $289M (PESCAR.INFO SHOP). Ver INFORME_SAP_
    # INVESTIGACION_2026-09-07.md en Desktop\BIKE DASHBOARD\ para detalle.
    # v3.3 (2026-09-08): agregar BPAddresses al $select (no $expand).
    # Historia:
    #   v3.0 → $select + $expand=BPAddresses → HTTP 400 "Cannot expand
    #          invalid navigation property 'BPAddresses'".
    #   v3.2 → sin $select → colgo >40min por payload gigante x BP (2688 x
    #          schema completo). Cancelado.
    #   v3.3 → $select con BPAddresses inline como campo — SL usualmente lo
    #          admite como estructura complex-type (no navigation) y devuelve
    #          el array inline. Balance velocidad/completitud.
    # Provincias map: /States?$filter=Country eq 'AR' → { '00': 'CIUDAD AUTONOMA...', ... }
    # Codigos con cero a la izquierda (AFIP). Reemplaza dependencia GEO.txt.
    provinces_map = load_ar_provinces_map_bq(cfg, session)
    bp_select = [
        'CardCode', 'CardName', 'CardType', 'GroupCode', 'Currency',
        'Address', 'City', 'ZipCode', 'Country',
        'EmailAddress', 'Phone1', 'Cellular',
        'PayTermsGrpCode',
        'SalesPersonCode', 'Valid', 'Frozen',
        'CreateDate', 'UpdateDate',
        'CreditLimit', 'MaxCommitment', 'CurrentAccountBalance',
        'BPAddresses',
        # 2026-10-22 conciliacion Paiva: UDF OCRD.U_DIVISION (ver flatten_bp).
        'U_DIVISION',
    ]
    bps = sl_fetch_all(
        cfg, session, '/b1s/v1/BusinessPartners', 'BP',
        select_fields=bp_select,
        filter_expr="CardType eq 'cCustomer'",
        max_docs=max_docs,
    )
    bp_rows = [flatten_bp(bp, sync_ts, provinces_map=provinces_map) for bp in bps]
    # v3.4 (2026-09-08): schema explicito — autodetect infirio state_sap_code
    # como INTEGER (perdio el cero a la izquierda: '00' CABA -> 0). Ahora
    # forzamos STRING para preservar el codigo AFIP como texto de 2 chars.
    bp_schema = [
        bigquery.SchemaField('card_code', 'STRING'),
        bigquery.SchemaField('card_name', 'STRING'),
        bigquery.SchemaField('card_type', 'STRING'),
        bigquery.SchemaField('group_code', 'INT64'),
        bigquery.SchemaField('currency', 'STRING'),
        bigquery.SchemaField('address', 'STRING'),
        bigquery.SchemaField('city', 'STRING'),
        bigquery.SchemaField('zip_code', 'STRING'),
        bigquery.SchemaField('state', 'STRING'),
        bigquery.SchemaField('state_sap_code', 'STRING'),  # ← forzado a STRING
        bigquery.SchemaField('country', 'STRING'),
        bigquery.SchemaField('email', 'STRING'),
        bigquery.SchemaField('phone1', 'STRING'),
        bigquery.SchemaField('cellular', 'STRING'),
        bigquery.SchemaField('pay_terms_group_code', 'INT64'),
        bigquery.SchemaField('credit_line', 'FLOAT64'),
        bigquery.SchemaField('credit_limit', 'FLOAT64'),
        bigquery.SchemaField('max_commitment', 'FLOAT64'),
        bigquery.SchemaField('current_account_balance', 'FLOAT64'),
        bigquery.SchemaField('sales_person_code', 'INT64'),
        bigquery.SchemaField('notes', 'STRING'),
        bigquery.SchemaField('valid', 'STRING'),
        bigquery.SchemaField('frozen', 'STRING'),
        bigquery.SchemaField('create_date', 'STRING'),
        bigquery.SchemaField('update_date', 'STRING'),
        # 2026-10-22 conciliacion Paiva: UDF OCRD.U_DIVISION como texto. SAP
        # devuelve '1'/'2'/'3' (nuevos) o strings legacy 'PESCA'/'BIKE & PESCA'
        # (migracion incompleta). Mantener STRING preserva ambos sin coercion.
        bigquery.SchemaField('u_division', 'STRING'),
        bigquery.SchemaField('_sync_timestamp', 'STRING'),
    ]
    _load_to_bq_with_schema(
        bq_client, BQ_TABLE_BP, bp_rows, 'BP',
        schema=bp_schema, dry_run=dry_run,
    )

    # === 2. Items (grupo PESCA con stock + precio)
    pesca_code = resolve_pesca_group_code(cfg, session)
    log(f'[grupo] PESCA = {pesca_code}')
    # v289 iter2 (2026-07-10): LastPurchasePrice/AvgStdPrice NO existen en el
    # schema del Item de este SAP (SL devolvio HTTP 400 en run #29). En SAP B1
    # el costo puede venir por warehouse en ItemWarehouseInfoCollection[]:
    #   .StandardAveragePrice  - precio promedio ponderado por deposito
    #   .Committed             - comprometido
    # Los extraemos en flatten_item() desde ese array.
    # v527 (2026-08-14): pedimos UDFs U_CATEGORIA / U_FAMILIA / U_SUBFAMILIA
    # de OITM (Ficha Tecnica Pesca) para usar como fallback cuando el
    # catalogo local (index.html PRODUCTS) no tiene el SKU. Si los UDFs
    # reales tienen otro nombre, SL responde 400 - en ese caso hay que
    # ajustar los nombres consultando a David.
    item_select_base = [
        'ItemCode', 'ItemName', 'ForeignName', 'ItemsGroupCode',
        'ItemWarehouseInfoCollection', 'ItemPrices',
        'Valid', 'Frozen', 'CreateDate', 'UpdateDate',
    ]
    # v527/v530 (2026-08-14): intentar con UDFs; si SL responde 400 (UDF con
    # otro nombre en este SAP), fallback al select base sin UDFs.
    # NOTA v530: sl_fetch_all hace sys.exit(4) en HTTP 400 (levanta SystemExit,
    # no Exception). Capturamos BaseException para no perder el fallback.
    # Confirmado prod 2026-08-14: los UDFs no se llaman U_CATEGORIA/U_FAMILIA/
    # U_SUBFAMILIA en este SAP - los UDFs reales hay que consultarlos a David.
    # v827+ (2026-09-08): U_CICLO_PROD para detectar PRE LANZAMIENTO en Pesca.
    # Alimenta el tablero PBI cuando se necesite filtrar/marcar SKUs no-vendibles.
    item_select = item_select_base + ['U_CATEGORIA', 'U_FAMILIA', 'U_SUBFAMILIA', 'U_CICLO_PROD']
    try:
        items = sl_fetch_all(
            cfg, session, '/b1s/v1/Items', 'ITEMS',
            select_fields=item_select,
            filter_expr=f"ItemsGroupCode eq {pesca_code}",
            max_docs=max_docs,
        )
    except (Exception, SystemExit) as e:
        log(f'[ITEMS] fallo con UDFs (probable nombre distinto en SAP): {e}')
        log('[ITEMS] reintentando sin UDFs (fallback a catalogo local solo)')
        # 2026-11-19: SAP SL cierra la conexión TCP tras responder HTTP 400.
        # El próximo session.get que reuse la conexión pooleada falla con
        # RemoteDisconnected. Antes de reintentar + de continuar con los
        # siguientes helpers (resolve_bike_group_code, etc.), descartamos
        # el pool de conexiones y volvemos a loguear SL para asegurar
        # cookies/B1SESSION fresh.
        try:
            session.close()
        except Exception:
            pass
        sl_login(cfg, session)
        items = sl_fetch_all(
            cfg, session, '/b1s/v1/Items', 'ITEMS',
            select_fields=item_select_base,
            filter_expr=f"ItemsGroupCode eq {pesca_code}",
            max_docs=max_docs,
        )
    item_rows = [flatten_item(it, PESCA_PRICE_LIST_NUM, sync_ts) for it in items]
    load_to_bq(bq_client, BQ_TABLE_ITEMS, item_rows, 'ITEMS', dry_run=dry_run)

    # v778 (2026-09-03): telemetria pre-fix bonus para Pesca. COWORK pidio
    # verificar que items Pesca tengan precio cargado en lista 11 (COSTO
    # ARTICULO ARS) antes de aplicar el mismo mecanismo que Bike para
    # arreglar el bug de valor_inventario_costo=0 en el tablero Pesca.
    # v790 (2026-09-04): extendido con distribucion por Currency. La
    # validacion post-v784 mostro que 771/773 items Pesca tienen la
    # lista 11 en OTRA currency (no ARS) — el fix con filtro Currency='ARS'
    # solo pobla 2 items. Necesitamos saber que currency tienen esos
    # 771 items para decidir si convertir con doc_rate o dejar nativo.
    n_pesca_costo_ars = 0
    currency_counts: dict = {}
    for it in items:
        for ip in (it.get('ItemPrices') or []):
            if ip.get('PriceList') == BIKE_PRICE_LIST_COSTO_ARS:
                n_pesca_costo_ars += 1
                curr = (ip.get('Currency') or '').strip() or '(vacio)'
                currency_counts[curr] = currency_counts.get(curr, 0) + 1
                break
    pct = (100 * n_pesca_costo_ars / len(items)) if items else 0
    log(f'[pesca-costo-ars/probe] {n_pesca_costo_ars}/{len(items)} items PESCA con precio en lista {BIKE_PRICE_LIST_COSTO_ARS} (COSTO ARTICULO ARS, {pct:.1f}%)')
    if currency_counts:
        curr_str = ', '.join(f'{c}={n}' for c, n in sorted(currency_counts.items(), key=lambda x: -x[1]))
        log(f'[pesca-costo-ars/currency] distribucion por Currency en lista 11: {curr_str}')

    # === 2b. Items BIKE (v777, 2026-09-03) — pass paralelo al de PESCA
    # Diseño: pipeline aditivo, NO toca sap_items_raw ni el tablero Pesca.
    # - Grupo BIKE (codigo 100) via lookup dinamico con fallback hardcoded.
    # - Costo desde price lists (ARS list 11, USD list 7) — en este SAP el
    #   costo no se carga como campo del Item.
    # - Precio venta desde price list 2 (USD).
    # - Stock vendible: whitelist warehouse 10 (unica fuente Bike).
    # - Stock transito: columna aparte (warehouse 02).
    # - Schema explicito FLOAT64 NULLABLE para los 3 campos monetarios,
    #   evita el bug del autodetect que en Pesca tipo cost_avg_ars como
    #   STRING cuando venia todo null.
    bike_code = resolve_bike_group_code(cfg, session)
    log(f'[grupo] BIKE = {bike_code}')
    # v778: probe individual de UDFs OITM Bike. Los que respondan 200 al SL
    # se agregan al $select. Los rechazados quedan como null en la tabla
    # (schema explicito mantiene las columnas siempre — evita re-migrar
    # schema si un UDF nuevo se rehabilita en SAP).
    bike_working_udfs = probe_bike_udfs(cfg, session, bike_code)
    bike_item_select = [
        'ItemCode', 'ItemName', 'ForeignName', 'ItemsGroupCode',
        'ItemWarehouseInfoCollection', 'ItemPrices',
        'Valid', 'Frozen', 'CreateDate', 'UpdateDate',
    ] + bike_working_udfs
    bike_items = sl_fetch_all(
        cfg, session, '/b1s/v1/Items', 'ITEMS_BIKE',
        select_fields=bike_item_select,
        filter_expr=f"ItemsGroupCode eq {bike_code}",
        max_docs=max_docs,
    )
    # v792 (2026-09-04): telemetria de distribucion Currency en lista 11
    # para Bike. COWORK mencionó que hay ~100 items Bike con lista 11 en
    # USD que hoy quedan out (flatten_item_bike filtra Currency='ARS'
    # estricto). Este probe reporta el conteo real para decidir si
    # agregamos una columna cost_list11_usd a bike o si el conteo es lo
    # suficientemente bajo para ignorarlo.
    bike_currency_counts: dict = {}
    for it in bike_items:
        for ip in (it.get('ItemPrices') or []):
            if ip.get('PriceList') == BIKE_PRICE_LIST_COSTO_ARS:
                curr = (ip.get('Currency') or '').strip() or '(vacio)'
                bike_currency_counts[curr] = bike_currency_counts.get(curr, 0) + 1
                break
    if bike_currency_counts:
        curr_str = ', '.join(f'{c}={n}' for c, n in sorted(bike_currency_counts.items(), key=lambda x: -x[1]))
        log(f'[bike-list11/currency] distribucion Currency lista 11 en {len(bike_items)} items Bike: {curr_str}')
    bike_rows = [flatten_item_bike(it, sync_ts) for it in bike_items]
    # Schema explicito: fuerza tipos aunque el batch entero venga null
    # (evita el bug autodetect que hace STRING inference cuando no puede
    # determinar el tipo). Todos los UDFs quedan como columnas del schema
    # aunque el probe los haya rechazado — asi el shape es estable y el
    # tablero Power BI no se rompe.
    bike_items_schema = [
        bigquery.SchemaField('item_code', 'STRING'),
        bigquery.SchemaField('item_name', 'STRING'),
        bigquery.SchemaField('foreign_name', 'STRING'),
        bigquery.SchemaField('items_group_code', 'INT64'),
        bigquery.SchemaField('valid', 'STRING'),
        bigquery.SchemaField('frozen', 'STRING'),
        bigquery.SchemaField('create_date', 'STRING'),
        bigquery.SchemaField('update_date', 'STRING'),
        bigquery.SchemaField('stock_total_sellable', 'INT64'),
        bigquery.SchemaField('stock_transito', 'INT64'),
        bigquery.SchemaField('stock_by_warehouse_json', 'STRING'),
        bigquery.SchemaField('committed_by_warehouse_json', 'STRING'),  # v839+
        bigquery.SchemaField('price_bike_usd', 'FLOAT64'),
        bigquery.SchemaField('cost_avg_ars', 'FLOAT64'),
        bigquery.SchemaField('cost_usd', 'FLOAT64'),
        # UDFs OITM (v778): 7 strings + 1 float. Orden coherente con
        # BIKE_UDF_MAP en el header del script. v782: `categoria` renombrada
        # a `clasificacion_abc` (COWORK confirmo que U_CATEG = ABC de
        # rotacion, no categoria de producto).
        bigquery.SchemaField('marca', 'STRING'),
        bigquery.SchemaField('clasificacion_abc', 'STRING'),
        bigquery.SchemaField('clase', 'STRING'),
        bigquery.SchemaField('mss', 'STRING'),
        bigquery.SchemaField('subcategoria', 'STRING'),
        bigquery.SchemaField('modelo', 'STRING'),
        bigquery.SchemaField('ciclo_producto', 'STRING'),
        bigquery.SchemaField('costo_articulo_usd', 'FLOAT64'),
        bigquery.SchemaField('_sync_timestamp', 'STRING'),
    ]
    _load_to_bq_with_schema(
        bq_client, BQ_TABLE_ITEMS_BIKE, bike_rows, 'ITEMS_BIKE',
        schema=bike_items_schema, dry_run=dry_run,
    )

    def cargar_documentos(path, entidad, doc_type, tabla, campos, doc_desde):
        def traer(filtro):
            return sl_fetch_all(cfg, session, path, entidad, select_fields=campos,
                                filter_expr=filtro, max_docs=max_docs)
        if not novedades:
            docs = traer(f"DocDate ge '{doc_desde}'")
            load_to_bq(bq_client, tabla, [flatten_doc(d, doc_type, sync_ts) for d in docs],
                       entidad, dry_run=dry_run)
            return
        abiertos = [r.doc_entry for r in bq_client.query(
            f"SELECT doc_entry FROM `{tabla}` WHERE document_status = 'bost_Open'",
            location=BQ_LOCATION).result()]
        docs = bq_incremental.traer_documentos(traer, abiertos, ahora, doc_desde)
        reemplazar_en_bq(bq_client, tabla, [flatten_doc(d, doc_type, sync_ts) for d in docs],
                         [d['DocEntry'] for d in docs], 'doc_entry', entidad, dry_run=dry_run)

    # === 3. Invoices (ultimos 24 meses)
    doc_select_invoices = [
        'DocEntry', 'DocNum', 'DocDate', 'DocDueDate',
        'DocumentStatus', 'Cancelled',
        'CardCode', 'CardName',
        'DocCurrency', 'DocTotal', 'DocTotalFc', 'DocRate',
        # v302+ (2026-07-20): PaidToDate para calcular saldo pendiente.
        # DocumentStatus='bost_Open' + saldo>0 = deuda vigente. Ver
        # v_deuda_por_vendedor en bigquery/views.sql.
        'PaidToDate',
        'DiscountPercent', 'TotalDiscount',
        'SalesPersonCode', 'Comments', 'JournalMemo',
        'PaymentGroupCode', 'Series',
        'CreationDate', 'UpdateDate',
        # 2026-10-22 conciliacion Paiva: numero fiscal AFIP.
        'FolioNumberFrom', 'FolioNumberTo', 'FolioPrefixString',
        'DocumentLines',
    ]
    cargar_documentos('/b1s/v1/Invoices', 'INVOICES', 'INVOICE', BQ_TABLE_INVOICES,
                      doc_select_invoices, since_iso_date)

    # === 3b. Credit Notes / Notas de Credito (v367+, 2026-07-30)
    # Endpoint SAP separado /b1s/v1/CreditNotes (schema identico a Invoices).
    # Motivacion: hasta hoy el pipeline solo cargaba Invoices -> Power BI
    # sobreestimaba la facturacion porque las NCs no se restaban. Bug
    # reportado por Mariano: Santiago aparecia con $29M cuando deberia ser
    # $18.9M (NC RC 1810 por -$10.1M nunca llegaba a BQ).
    # Fix: cargar CNs a tabla separada + UNION ALL en v_ventas_lineas y
    # v_facturas_sap con signo negativo en cantidad/importe_linea_ars/doc_total.
    # Mismo doc_select que Invoices (incluye PaidToDate por consistencia,
    # aunque en CNs no aplica igual — sirve para el UNION uniforme).
    cargar_documentos('/b1s/v1/CreditNotes', 'CREDIT_NOTES', 'CREDIT_NOTE', BQ_TABLE_CREDIT_NOTES,
                      doc_select_invoices, since_iso_date)

    # Cotizaciones + Ordenes + PO usan el select viejo (sin PaidToDate,
    # que en esos tipos no aplica).
    doc_select = [
        'DocEntry', 'DocNum', 'DocDate', 'DocDueDate',
        'DocumentStatus', 'Cancelled',
        'CardCode', 'CardName',
        'DocCurrency', 'DocTotal', 'DocTotalFc', 'DocRate',
        'DiscountPercent', 'TotalDiscount',
        'SalesPersonCode', 'Comments', 'JournalMemo',
        'PaymentGroupCode', 'Series',
        'CreationDate', 'UpdateDate',
        # 2026-10-22 conciliacion Paiva: fol_num_* en NC + Order/Quotation/PO
        # para consistencia del UNION. En Quotation/Order/PO estos campos
        # suelen venir null y no molesta — van en lines_json fallback.
        'FolioNumberFrom', 'FolioNumberTo', 'FolioPrefixString',
        'DocumentLines',
    ]

    # === 4. Quotations (ultimos 24 meses)
    cargar_documentos('/b1s/v1/Quotations', 'QUOTATIONS', 'QUOTATION', BQ_TABLE_QUOTATIONS,
                      doc_select, since_iso_date)

    # === 5. Orders (ultimos 24 meses). Sales Orders son ORDR/RDR1 en SAP.
    # Necesarias para calcular Backorder = Cantidad_Quotation - Cantidad_SO
    # generada por Administracion. Cada linea de Order tiene RemainingOpenQuantity
    # (cuanto sigue abierto sin facturar) - eso alimenta el KPI backorder.
    # Mismo doc_select que Invoices/Quotations (misma estructura de documento
    # marketing de ventas).
    cargar_documentos('/b1s/v1/Orders', 'ORDERS', 'ORDER', BQ_TABLE_ORDERS,
                      doc_select, since_iso_date)

    # === 6. Purchase Orders (ultimos 24 meses). Hoy vacio o casi vacio -
    # Shimano PESCA arranca a cargar POs con fecha estimada de llegada mas
    # adelante. Cuando lo hagan, el dashboard Power BI va a mostrar
    # "ASIGNADO a embarque" + Prox. embarque para los SKUs con PO abierta.
    cargar_documentos('/b1s/v1/PurchaseOrders', 'PURCHASE_ORDERS', 'PURCHASE_ORDER', BQ_TABLE_PURCHASE_ORDERS,
                      doc_select, since_iso_date)

    # === 7. DeliveryNotes (ultimos 24 meses). v386+ (2026-08-03).
    # Aunque las Invoices Shimano se generan directo desde SO (BaseType=17),
    # existen ~18k DeliveryNotes paralelas que registran el pase a deposito
    # (transferencia de propiedad al cliente). El pipeline REMITIDO en Power
    # BI usa v_remitos_lineas con regla hibrida MAX(delivery, invoice): si
    # el SO tiene Delivery se usa la fecha del remito; si no, fallback a
    # fecha de factura (caso SEBASTIAN SALES fact 18364 documentado).
    # Mismo doc_select que Invoices/Orders. Ventana 12 meses (hardcodeada,
    # menor que HISTORY_MONTHS global) porque hay ~18k deliveries totales en
    # SAP y el fetch de 24 meses hacia timeout el workflow (45 min). Con 12
    # meses baja a ~9k -> ~7 min de fetch, sano dentro del timeout.
    # Suficiente para el reporte % Cumplimiento del vendedor (mensual).
    deliveries_history_months = min(12, history_months)
    deliveries_since_dt = datetime.now(timezone.utc) - timedelta(days=deliveries_history_months * 31)
    deliveries_since_iso = deliveries_since_dt.strftime('%Y-%m-%d')
    log(f'[SL/DELIVERIES] ventana propia: {deliveries_since_iso} ({deliveries_history_months} meses)')
    cargar_documentos('/b1s/v1/DeliveryNotes', 'DELIVERIES', 'DELIVERY', BQ_TABLE_DELIVERIES,
                      doc_select, deliveries_since_iso)

    # === 8. Returns (contrapartida fisica de Delivery, v386.2+ 2026-08-04)
    # Endpoint SL: /b1s/v1/Returns (tabla ORIN/RIN1 en SAP B1). Cuando un
    # cliente devuelve mercaderia se genera un Return (mueve inventario de
    # vuelta al deposito) + una Credit Note (resta contable de la factura
    # original). Sin restar Returns, v_remitos_lineas quedaba inflada por
    # las devoluciones. Volumen bajo (~216 docs totales, ~37/mes recientes)
    # asi que no impacta timeout. Misma ventana 12 meses que deliveries.
    cargar_documentos('/b1s/v1/Returns', 'RETURNS', 'RETURN', BQ_TABLE_RETURNS,
                      doc_select, deliveries_since_iso)

    # === 8b. PurchaseDeliveryNotes (v765+, 2026-09-01) — Mariano pedido.
    # Recepciones de mercaderia contra Purchase Order (OPDN/PDN1 en SAP B1).
    # Cada linea tiene ItemCode, Quantity recibida, WarehouseCode destino, y
    # LineTotal. Es la MEJOR fuente para "unidades recibidas mes" fisicas al
    # deposito, distinto de qty_incoming (POs abiertas = futuro embarque).
    # Endpoint: /b1s/v1/PurchaseDeliveryNotes. Schema doc marketing igual a
    # Invoices/Orders/Deliveries — flatten_doc generico funciona.
    # Volumen esperado: bajo-medio (una recepcion por embarque, ~30-50/mes).
    # Ventana propia 12 meses (misma logica que Deliveries).
    pdn_history_months = min(12, history_months)
    pdn_since_dt = datetime.now(timezone.utc) - timedelta(days=pdn_history_months * 31)
    pdn_since_iso = pdn_since_dt.strftime('%Y-%m-%d')
    log(f'[SL/PDN] ventana propia: {pdn_since_iso} ({pdn_history_months} meses)')
    pdns = sl_fetch_all(
        cfg, session, '/b1s/v1/PurchaseDeliveryNotes', 'PURCHASE_DELIVERY_NOTES',
        select_fields=doc_select,
        filter_expr=f"DocDate ge '{pdn_since_iso}'",
        max_docs=max_docs,
    )
    pdn_rows = [flatten_doc(d, 'PURCHASE_DELIVERY_NOTE', sync_ts) for d in pdns]
    load_to_bq(bq_client, BQ_TABLE_PDN, pdn_rows, 'PURCHASE_DELIVERY_NOTES', dry_run=dry_run)

    # === 8c. InventoryGenEntries (v765+, 2026-09-01) — Mariano pedido.
    # Entradas de inventario SIN Purchase Order (OIGN/IGN1 en SAP B1). Usadas
    # para ajustes manuales, transferencias entre depositos, produccion, etc.
    # Aporta al total de "unidades recibidas mes" ademas de PDN.
    # Endpoint: /b1s/v1/InventoryGenEntries. Schema mas simple que docs
    # marketing (sin CardCode etc.) pero flatten_doc lo maneja porque los
    # campos faltantes quedan None.
    # Volumen esperado: bajo (~10-20/mes).
    igns = sl_fetch_all(
        cfg, session, '/b1s/v1/InventoryGenEntries', 'INVENTORY_GEN_ENTRIES',
        select_fields=doc_select,
        filter_expr=f"DocDate ge '{pdn_since_iso}'",
        max_docs=max_docs,
    )
    ign_rows = [flatten_doc(d, 'INVENTORY_GEN_ENTRY', sync_ts) for d in igns]
    load_to_bq(bq_client, BQ_TABLE_IGN, ign_rows, 'INVENTORY_GEN_ENTRIES', dry_run=dry_run)

    # === 8d. InventoryTransfers (v768+, 2026-09-02) — Mariano pedido.
    # Movimientos entre depositos (OWTR/WTR1). Alimenta la definicion negocio
    # "entrada de stock" = arribo al warehouse 11. Ejemplo tipico Shimano:
    # importacion llega al dep 07 via IGN, despues se transfiere al 11 via WTR.
    # v_entradas_stock cuenta el arribo al 11 (WTR con ToWhsCode='11') como la
    # entrada real; el IGN al 07 queda en la tabla con flag pero no suma a
    # "unidades recibidas mes" para evitar doble conteo.
    # Volumen esperado: bajo-medio (~50-100 WTR/mes).
    # Ventana propia 12 meses (misma logica que PDN/IGN).
    # NOTA schema: InventoryTransfers NO tiene CardCode/CardName; flatten_doc
    # los deja como null automaticamente. Los campos importantes viven en las
    # DocumentLines: ItemCode, Quantity, WarehouseCode (=ToWhsCode destino),
    # FromWarehouseCode (origen).
    # v768.1: endpoint corregido de /InventoryTransfers a /StockTransfers.
    # v768.2: doc_select propio (fallo — 'DocDueDate' invalid).
    # v768.3: sin $select (fallo — trae 65 docs pero SIN DocumentLines).
    # v768.4: full schema + $expand=DocumentLines. En SL de SAP B1,
    #         DocumentLines es un navigation property que NO se incluye por
    #         default en muchos endpoints. Sin expand, el JSON viene sin
    #         `DocumentLines` y flatten_doc guarda lines_json=null, con lo
    #         que UNNEST(lines_json) en la vista da 0 filas.
    # v768.7 (final): fetch sin $select (full schema, evita rechazos por
    # campos invalidos de otros docs marketing) y alias inline
    # StockTransferLines -> DocumentLines para flatten_doc generico.
    # Confirmed via v768.6 debug: nav property real es StockTransferLines.
    # Also: FromWarehouse/ToWarehouse a nivel HEADER; FromWarehouseCode/
    # WarehouseCode (dest) a nivel LINE — la vista v_entradas_stock usa los
    # de line que son consistentes con el patron IGN/PDN.
    wtrs = sl_fetch_all(
        cfg, session, '/b1s/v1/StockTransfers', 'STOCK_TRANSFERS',
        select_fields=None,
        filter_expr=f"DocDate ge '{pdn_since_iso}'",
        max_docs=max_docs,
    )
    for w in wtrs:
        if 'StockTransferLines' in w and 'DocumentLines' not in w:
            w['DocumentLines'] = w.pop('StockTransferLines')
    wtr_rows = [flatten_doc(d, 'STOCK_TRANSFER', sync_ts) for d in wtrs]
    load_to_bq(bq_client, BQ_TABLE_INV_TRANSFERS, wtr_rows, 'STOCK_TRANSFERS', dry_run=dry_run)

    # ============================================================
    # COBRANZAS v2 (2026-09-07): 3 endpoints nuevos para tablero Bike.
    # Ver Desktop\BIKE DASHBOARD\INFORME_SAP_INVESTIGACION_2026-09-07.md.
    # ============================================================

    # === COBRANZAS-A. Banks (catalogo, 86 rows).
    # Endpoint chico. Sin filter (traemos los 86 completos). Solo lo que
    # necesita la vista dim_bancos para cruzar BankCode -> BankName.
    banks = sl_fetch_all(
        cfg, session, '/b1s/v1/Banks', 'BANKS',
        select_fields=['BankCode', 'BankName', 'CountryCode', 'SwiftNo', 'IBAN',
                       'AbsoluteEntry', 'AccountforOutgoingChecks',
                       'BranchforOutgoingChecks', 'NextCheckNumber',
                       'DefaultBankAccountKey'],
        max_docs=max_docs,
    )
    bank_rows = [flatten_bank(b, sync_ts) for b in banks]
    load_to_bq(bq_client, BQ_TABLE_BANKS, bank_rows, 'BANKS', dry_run=dry_run)

    # === COBRANZAS-B. IncomingPayments + PaymentChecks (12 meses).
    # SL de Shimano rechaza $expand=PaymentChecks (HTTP 400 "invalid navigation
    # property" — probado en run #34152448287 del 2026-09-07 y confirmado con
    # investigar-sap-sl.mjs del proyecto BIKE DASHBOARD).
    #
    # Fix: 2 pasos. Primero fetch de headers sin expand (rapido, 1 request por
    # pagina de 500). Despues fetch per-doc de PaymentChecks solo para los
    # pagos que probablemente tienen cheques (CashSum=0 AND TransferSum=0 en
    # header). Ese subset es ~33% del total (2.190 de 6.684 en Bike 12m).
    # Con ThreadPoolExecutor max_workers=8, procesa esos ~2.190 en ~1-2 min.
    ip_since_iso = since_iso_date
    filtro_pagos = f"DocDate ge '{ip_since_iso}'"
    if novedades:
        ultimo = next(iter(bq_client.query(
            f'SELECT IFNULL(MAX(doc_entry), 0) AS n FROM `{BQ_TABLE_INCOMING_PAYMENTS}`',
            location=BQ_LOCATION).result())).n
        filtro_pagos = bq_incremental.filtro_pagos(ahora, ultimo)
    ips = sl_fetch_all(
        cfg, session, '/b1s/v1/IncomingPayments', 'INCOMING_PAYMENTS',
        filter_expr=filtro_pagos,
        max_docs=max_docs,
    )
    # Fan-out headers.
    ip_rows = [flatten_incoming_payment(p, sync_ts) for p in ips]

    # Filter: pagos que probablemente tienen cheques (todo lo que no es cash ni
    # transferencia pura). Bike es ~33%, Pesca podria ser distinto.
    def _has_check_potential(p):
        cash = p.get('CashSum') or 0
        transfer = p.get('TransferSum') or 0
        return cash == 0 and transfer == 0
    payment_entries_con_cheques = [p.get('DocEntry') for p in ips if _has_check_potential(p) and p.get('DocEntry') is not None]
    payment_headers_by_de = {p.get('DocEntry'): p for p in ips}
    log(f'[COBRANZAS-B] IncomingPayments 12m: {len(ips)} total, {len(payment_entries_con_cheques)} con cheques (fetch per-doc)')

    # Fetch per-doc de PaymentChecks en paralelo.
    checks_by_de = sl_fetch_nested_per_doc(
        cfg, session, payment_entries_con_cheques,
        '/b1s/v1/IncomingPayments({doc_entry})/PaymentChecks',
        'PaymentChecks', 'PAYMENT_CHECKS',
        max_workers=8,
    )
    # Fan-out cheques como rows aparte con FK a la cabecera.
    check_rows = []
    for payment_de, checks in checks_by_de.items():
        header = payment_headers_by_de.get(payment_de, {})
        payment_dd = header.get('DocDate')
        payment_cc = header.get('CardCode')
        for c in (checks or []):
            check_rows.append(flatten_payment_check(c, payment_de, payment_dd, payment_cc, sync_ts))
    pagos_traidos = [p['DocEntry'] for p in ips if p.get('DocEntry') is not None]

    def cargar_pagos(tabla, filas, entidad, clave):
        if novedades:
            reemplazar_en_bq(bq_client, tabla, filas, pagos_traidos, clave, entidad, dry_run=dry_run)
        else:
            load_to_bq(bq_client, tabla, filas, entidad, dry_run=dry_run)

    cargar_pagos(BQ_TABLE_INCOMING_PAYMENTS, ip_rows, 'INCOMING_PAYMENTS', 'doc_entry')
    cargar_pagos(BQ_TABLE_PAYMENT_CHECKS, check_rows, 'PAYMENT_CHECKS', 'payment_doc_entry')
    log(f'[COBRANZAS-B] loaded: {len(ip_rows)} pagos / {len(check_rows)} cheques')

    # v1553 (2026-11-05): PaymentInvoices (RCT2) — lineas que aplican el pago a facturas.
    # Habilita DSO literal via join contra v_facturas_sap. $expand=PaymentInvoices rechazado
    # por Shimano SL (mismo bug que PaymentChecks); fetch per-doc paralelo con max_workers=8.
    # Aplica a TODOS los pagos (sin pre-filter) porque practicamente todo pago no-anticipo
    # aplica a >= 1 factura. Los pagos a cuenta (on account) devuelven lista vacia — OK.
    payment_entries_all = [p.get('DocEntry') for p in ips if p.get('DocEntry') is not None]
    log(f'[COBRANZAS-B] PaymentInvoices fetch: {len(payment_entries_all)} pagos per-doc')
    invoices_by_de = sl_fetch_nested_per_doc(
        cfg, session, payment_entries_all,
        '/b1s/v1/IncomingPayments({doc_entry})/PaymentInvoices',
        'PaymentInvoices', 'PAYMENT_INVOICES',
        max_workers=8,
    )
    # Fan-out: 1 pago con N facturas aplicadas -> N rows.
    invoice_app_rows = []
    for payment_de, inv_lines in invoices_by_de.items():
        header = payment_headers_by_de.get(payment_de, {})
        payment_dd = header.get('DocDate')
        payment_cc = header.get('CardCode')
        payment_cancelled = header.get('Cancelled')
        for il in (inv_lines or []):
            invoice_app_rows.append(flatten_payment_invoice(
                il, payment_de, payment_dd, payment_cc, payment_cancelled, sync_ts))
    cargar_pagos(BQ_TABLE_PAYMENT_INVOICES, invoice_app_rows, 'PAYMENT_INVOICES',
                 'payment_doc_entry')
    log(f'[COBRANZAS-B] loaded: {len(invoice_app_rows)} aplicaciones factura<-pago')

    # === COBRANZAS-C. Deposits + CheckLines (12 meses).
    # Mismo bug que COBRANZAS-B: $expand=CheckLines rechazado por SL.
    # Fix: fetch per-doc de CheckLines. Deposits son mucho menos (~267 en 12m),
    # asi que llamamos per-doc para TODOS (sin filter previo).
    # Deposits NO tiene columna Cancelled scalar (probado 2026-09-07) — filter
    # solo por DepositDate.
    deps = sl_fetch_all(
        cfg, session, '/b1s/v1/Deposits', 'DEPOSITS',
        filter_expr=f"DepositDate ge '{ip_since_iso}'",
        max_docs=max_docs,
    )
    dep_rows = [flatten_deposit(d, sync_ts) for d in deps]
    deposit_headers_by_ae = {d.get('AbsEntry'): d for d in deps}
    deposit_entries = [d.get('AbsEntry') for d in deps if d.get('AbsEntry') is not None]

    # Fetch per-doc de CheckLines en paralelo.
    check_lines_by_ae = sl_fetch_nested_per_doc(
        cfg, session, deposit_entries,
        '/b1s/v1/Deposits({doc_entry})/CheckLines',
        'CheckLines', 'DEPOSIT_CHECK_LINES',
        max_workers=8,
    )
    dep_check_rows = []
    for dep_ae, check_lines in check_lines_by_ae.items():
        header = deposit_headers_by_ae.get(dep_ae, {})
        dep_dd = header.get('DepositDate')
        for c in (check_lines or []):
            dep_check_rows.append(flatten_deposit_check(c, dep_ae, dep_dd, sync_ts))
    load_to_bq(bq_client, BQ_TABLE_DEPOSITS, dep_rows, 'DEPOSITS', dry_run=dry_run)
    load_to_bq(bq_client, BQ_TABLE_DEPOSIT_CHECKS, dep_check_rows, 'DEPOSIT_CHECKS', dry_run=dry_run)
    log(f'[COBRANZAS-C] loaded: {len(dep_rows)} deposits / {len(dep_check_rows)} check-lines')

    # === 7. Targets mensuales (Firestore -> BigQuery)
    # Coleccion `targets` en Firestore (una fila por vendedor+ano+mes).
    # Doc ID canonico: {vendorKey_normalizado}_{year}_{MM} (unico por combinacion).
    # WRITE_TRUNCATE: garantiza dedup por construccion (borra y reescribe todo).
    # No usamos Firestore Extension porque son ~50 docs y este pull es mas simple.
    # v311+: schema explicito para forzar las columnas target_reel/canas/lineas_ars
    # aunque vengan todas null. Sin schema, autodetect las dropea (bug conocido
    # tipo el que tuvimos con paid_to_date en sap_invoices_raw).
    target_rows = sync_targets_from_firestore(db, sync_ts)
    _target_schema = [
        bigquery.SchemaField('doc_id', 'STRING'),
        bigquery.SchemaField('seller_id', 'STRING'),
        bigquery.SchemaField('year', 'INT64'),
        bigquery.SchemaField('month', 'INT64'),
        bigquery.SchemaField('target_ars', 'FLOAT64'),
        bigquery.SchemaField('target_reel_ars', 'FLOAT64'),
        bigquery.SchemaField('target_canas_ars', 'FLOAT64'),
        bigquery.SchemaField('target_lineas_ars', 'FLOAT64'),
        # v1152 (2026-10-06): nueva columna target_visitas (cantidad entera,
        # independiente del target_ars). Alimenta v_targets.target_visitas
        # para visualizacion en PowerBI.
        bigquery.SchemaField('target_visitas', 'INT64'),
        bigquery.SchemaField('updated_at', 'TIMESTAMP'),
        bigquery.SchemaField('updated_by', 'STRING'),
        bigquery.SchemaField('updated_by_email', 'STRING'),
        bigquery.SchemaField('_sync_timestamp', 'TIMESTAMP'),
    ]
    _load_to_bq_with_schema(bq_client, BQ_TABLE_TARGETS, target_rows, 'TARGETS', _target_schema, dry_run=dry_run)

    # === 7b. VDI Target Altas (Firestore -> BigQuery) v1557+ (2026-11-18)
    # Coleccion `vdi_target_altas`: un doc por (vendor, YYYYMM) con array
    # altaFsIds de IDs de clientes marcados como alta en ese mes.
    # Alimenta la vista v_altas_marcadas_por_mes_vendedor y la tabla
    # "Target - Altas De Cuentas por VDI" del Power BI.
    vdi_target_altas_rows = sync_vdi_target_altas_from_firestore(db, sync_ts)
    _vdi_target_altas_schema = [
        bigquery.SchemaField('doc_id', 'STRING'),
        bigquery.SchemaField('vendor', 'STRING'),
        bigquery.SchemaField('month', 'STRING'),
        bigquery.SchemaField('month_date', 'DATE'),
        bigquery.SchemaField('cantidad_altas', 'INT64'),
        bigquery.SchemaField('alta_fs_ids', 'STRING', mode='REPEATED'),
        bigquery.SchemaField('updated_at', 'TIMESTAMP'),
        bigquery.SchemaField('updated_by', 'STRING'),
        bigquery.SchemaField('_sync_timestamp', 'TIMESTAMP'),
    ]
    _load_to_bq_with_schema(
        bq_client, BQ_TABLE_VDI_TARGET_ALTAS, vdi_target_altas_rows,
        'VDI_TARGET_ALTAS', _vdi_target_altas_schema, dry_run=dry_run,
        truncate_on_empty=True,
    )

    # === 8. Campanias comerciales (Firestore -> BigQuery)  v367+
    # Coleccion `campaigns` en Firestore (una fila por campania). Doc ID = auto.
    # WRITE_TRUNCATE dedup por construccion. Schema explicito porque skus_json
    # y scope_values_json son STRING que van a UNNEST via JSON_EXTRACT_ARRAY
    # en la vista v_campanias_progreso (mismo patron que sap_invoices_raw.lines_json).
    # Alimenta hoja "CAMPAÑAS" del TABLERO SAR (Power BI).
    campaign_rows = sync_campaigns_from_firestore(db, sync_ts)
    _campaign_schema = [
        bigquery.SchemaField('campaign_id', 'STRING'),
        bigquery.SchemaField('name', 'STRING'),
        bigquery.SchemaField('familia', 'STRING'),
        bigquery.SchemaField('subfamilia', 'STRING'),
        bigquery.SchemaField('skus_json', 'STRING'),
        bigquery.SchemaField('skus_count', 'INT64'),
        bigquery.SchemaField('target_type', 'STRING'),
        bigquery.SchemaField('target_amount', 'FLOAT64'),
        bigquery.SchemaField('start_date', 'DATE'),
        bigquery.SchemaField('end_date', 'DATE'),
        bigquery.SchemaField('scope', 'STRING'),
        bigquery.SchemaField('scope_values_json', 'STRING'),
        bigquery.SchemaField('created_by', 'STRING'),
        bigquery.SchemaField('created_by_email', 'STRING'),
        bigquery.SchemaField('created_at', 'TIMESTAMP'),
        bigquery.SchemaField('archived', 'BOOL'),
        bigquery.SchemaField('archived_at', 'TIMESTAMP'),
        bigquery.SchemaField('archived_by', 'STRING'),
        bigquery.SchemaField('_sync_timestamp', 'TIMESTAMP'),
    ]
    # v373+ (2026-08-02): truncate_on_empty=True porque si Pablo borra la
    # ultima campania activa, la vista v_campanias_progreso debe reflejar
    # el estado real (0 filas), no seguir mostrando la campania zombie.
    # Ver docstring de _load_to_bq_with_schema para contexto completo.
    _load_to_bq_with_schema(bq_client, BQ_TABLE_CAMPAIGNS, campaign_rows, 'CAMPAIGNS', _campaign_schema, dry_run=dry_run, truncate_on_empty=True)

    # === 8b. Lista de Espera (Firestore -> BigQuery) v997 (2026-09-18)
    # Coleccion `revision_waitlist`: un doc por pedido en espera, con items[]
    # array de {code, desc, qty, firstDisponible, firstStockTotal, firstBackorder}.
    # Aplanado a rows por (doc, item) para permitir join con v_inventario en
    # la vista v_waitlist_disponible_ars.
    # Regla de negocio v974: Lista de Espera NO compromete stock — la vista
    # BQ estima cuanto va a entrar SAP CUANDO el VDE confirme (usa stock actual
    # x precio ARS).
    # truncate_on_empty=True: si vaciaron la lista, la vista debe mostrar 0.
    waitlist_rows = sync_waitlist_from_firestore(db, sync_ts)
    _waitlist_schema = [
        bigquery.SchemaField('doc_id',             'STRING'),
        bigquery.SchemaField('item_index',         'INT64'),
        bigquery.SchemaField('client_name',        'STRING'),
        bigquery.SchemaField('client_province',    'STRING'),
        bigquery.SchemaField('client_locality',    'STRING'),
        bigquery.SchemaField('client_card_code',   'STRING'),
        bigquery.SchemaField('owner_uid',          'STRING'),
        bigquery.SchemaField('owner_email',        'STRING'),
        bigquery.SchemaField('owner_display_name', 'STRING'),
        bigquery.SchemaField('owner_vendor',       'STRING'),
        bigquery.SchemaField('vendor_assigned',    'STRING'),
        bigquery.SchemaField('order_number',       'INT64'),
        bigquery.SchemaField('source',             'STRING'),
        bigquery.SchemaField('from_pedido_fs_id',  'STRING'),
        bigquery.SchemaField('from_pedido_month',  'STRING'),
        bigquery.SchemaField('delivery_method',    'STRING'),
        bigquery.SchemaField('source_excel_path',  'STRING'),
        bigquery.SchemaField('source_excel_name',  'STRING'),
        bigquery.SchemaField('item_code',          'STRING'),
        bigquery.SchemaField('item_desc',          'STRING'),
        bigquery.SchemaField('item_qty',           'FLOAT64'),
        bigquery.SchemaField('first_stock_total',  'FLOAT64'),
        bigquery.SchemaField('first_backorder',    'FLOAT64'),
        bigquery.SchemaField('first_disponible',   'FLOAT64'),
        bigquery.SchemaField('created_at',         'TIMESTAMP'),
        bigquery.SchemaField('updated_at',         'TIMESTAMP'),
        bigquery.SchemaField('_sync_timestamp',    'TIMESTAMP'),
    ]
    _load_to_bq_with_schema(bq_client, BQ_TABLE_WAITLIST, waitlist_rows, 'WAITLIST', _waitlist_schema, dry_run=dry_run, truncate_on_empty=True)

    # === 9. Dashboard snapshot (BQ -> Firestore) v367+
    # Agrega v_facturas_sap + v_ventas_lineas por (vendor, año, mes) y escribe
    # a Firestore sap_snapshot/{vendorKey_YYYYMM}. Alimenta el modal Dashboard
    # de la app (KPIs facturado real SAP + unidades + % cumplimiento).
    # Corre AL FINAL porque depende de v_facturas_sap y v_ventas_lineas
    # (views que ya leen datos de sap_invoices_raw + sap_credit_notes_raw
    # actualizados por los steps 3 y 3b de este mismo script).
    try:
        sync_dashboard_snapshot_to_firestore(bq_client, db, dry_run=dry_run)
    except Exception as e:
        # No detener el cron si esto falla — el snapshot se puede reintentar
        # solo. El resto de la sync (raw + campaigns + targets) YA quedo OK.
        log(f'[SNAPSHOT] fallo (no bloqueante): {e}')

    # === 10. Pedido -> estado SAP (BQ -> Firestore) v378+ (2026-08-02)
    # Para cada pedido con transferidoSAP.docNum, deriva el estado macro
    # del flujo SAP (SQ open -> SO -> Invoice -> Cobrada) y escribe
    # sapEstado + sapEstadoDetalles al doc de Firestore. Frontend usa esto
    # para mostrar un badge en la card CONFIRMADOS.
    try:
        sync_pedido_estados_to_firestore(bq_client, db, dry_run=dry_run)
    except Exception as e:
        log(f'[PEDIDO_ESTADO] fallo (no bloqueante): {e}')

    # === 11. Backorder por vendedor (BQ -> Firestore) v398+ (2026-08-05)
    # Alimenta la nueva tab BACKORDERS de la app. 1 doc por vendedor en
    # backorder_snapshot/{VENDOR_NORM} con array de lineas SQ pendientes.
    # Uso: cuando llega mercaderia el vendedor busca el SKU y ve que
    # clientes lo tenian pedido para avisarles.
    try:
        sync_backorder_snapshot_to_firestore(bq_client, db, dry_run=dry_run)
    except Exception as e:
        log(f'[BACKORDER] fallo (no bloqueante): {e}')

    # === 11a. Back order materializado para el Dashboard de Ventas (BQ -> BQ)
    # La vista tarda minutos; el CF lee estas tablas. Va antes de 11b porque
    # la foto diaria copia backorder_dashboard_actual.
    try:
        sync_backorder_dashboard_tables(bq_client, dry_run=dry_run)
    except Exception as e:
        log(f'[BO_DASH] fallo (no bloqueante): {e}')

    # === 11b. Foto diaria del back order (BQ -> BQ) Dashboard de Ventas
    # Una vez por dia (primera corrida >= 23:00 ART) guarda v_backorder_dashboard
    # en backorder_daily_snapshot para graficar la evolucion del back order.
    try:
        sync_backorder_daily_snapshot(bq_client, dry_run=dry_run)
    except Exception as e:
        log(f'[BO_DAILY] fallo (no bloqueante): {e}')

    # === 12. SKU ventas snapshot (BQ -> Firestore) v42x+ (2026-08-06)
    # Agrega v_ventas_lineas por (item_code, año, mes) ventana 13 meses y
    # escribe 1 doc por SKU con array de meses a sku_ventas_snapshot.
    # Alimenta el modal FORECAST admin-only (src/domains/forecast.js).
    try:
        sync_sku_ventas_snapshot_to_firestore(bq_client, db, dry_run=dry_run)
    except Exception as e:
        log(f'[SKU_VENTAS] fallo (no bloqueante): {e}')

    # === 13. Facturacion snapshot (BQ -> Firestore) v482 (2026-08-12)
    # Agrega v_ventas_lineas por vendedor (hoy, mes actual, año actual) y
    # escribe 1 doc por vendedor + TOTAL_NACIONAL nacional a facturacion_snapshot.
    # Alimenta las 2 cards del sidebar-left (Facturacion Diaria + Cumplimiento).
    # Fuente = misma que PowerBI (importe_linea_ars con is_pesca=TRUE).
    try:
        sync_facturacion_snapshot_to_firestore(bq_client, db, dry_run=dry_run)
    except Exception as e:
        log(f'[FACTURACION] fallo (no bloqueante): {e}')

    # === 14. Campania snapshot (BQ -> Firestore) v532 (2026-08-18)
    # Agrega v_campanias_progreso a Firestore campania_snapshot para que la
    # card 'Campanias activas' del Dashboard app muestre facturado REAL SAP
    # (antes usaba globalPedidos = solo pedidos via app = $0 permanente).
    # Match 1:1 con Power BI hoja CAMPANIAS.
    try:
        sync_campania_snapshot_to_firestore(bq_client, db, dry_run=dry_run)
    except Exception as e:
        log(f'[CAMPANIA_SNAP] fallo (no bloqueante): {e}')

    # === 15. Dashboard Visuales (BQ -> Firestore) v641 (2026-08-26)
    # Popula dashboard_visuales/global con topSkus (SUM cantidad por SKU del
    # mes actual) + facturacionDiaria (running total ARS por dia del mes).
    # Alimenta el tab Visuales del Dashboard app (v640). Fuente is_pesca=TRUE
    # (matchea PowerBI). Sin IVA.
    try:
        sync_dashboard_visuales_to_firestore(bq_client, db, dry_run=dry_run)
    except Exception as e:
        log(f'[DASHBOARD_VIS] fallo (no bloqueante): {e}')

    # === 16. Vendedores de SAP (nombres). Al final: si falla, el resto ya quedó cargado.
    sync_vendedores_sap(cfg, session, bq_client, sync_ts, dry_run=dry_run)

    log('=== sync_sap_to_bigquery END OK ===')


if __name__ == '__main__':
    main()
