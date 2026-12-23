"""audit_waitlist_integrity.py

Avisa solo de problemas reales de la lista de espera y los pedidos:
  1. Dos o más pedidos vigentes con el mismo número de orden.
  2. Una orden en espera todavía abierta cuyo número ya tiene un pedido
     vigente: se puede volver a confirmar y duplicar el pedido.

No son problema, y no avisan: los pedidos cancelados y las órdenes en espera
cerradas (stage 'consumed' o closedAt). La app las conserva a propósito y las
ignora; no hay que borrarlas.

Uso local:
    export FIREBASE_SERVICE_ACCOUNT="$(cat ~/Downloads/app-vendedores-shimano-firebase-adminsdk-fbsvc-71fc15072e.json)"
    python scripts/audit_waitlist_integrity.py

Uso via GH Actions:
    ver .github/workflows/audit-waitlist-integrity.yml

Salida:
    exit 0 → OK, sin alertas
    exit 2 → alertas encontradas (el workflow falla, notifica en GH Actions)
    exit 1 → error interno
"""
import json
import os
import sys

from registro_publico import priv


def init_firestore():
    # Acá adentro para que las pruebas usen evaluar() sin instalar Firebase.
    import firebase_admin
    from firebase_admin import credentials, firestore

    sa_json = os.environ.get('FIREBASE_SERVICE_ACCOUNT')
    if not sa_json:
        print('ERROR: FIREBASE_SERVICE_ACCOUNT env var no seteada')
        sys.exit(1)
    try:
        sa_data = json.loads(sa_json)
    except json.JSONDecodeError as e:
        print(f'ERROR: FIREBASE_SERVICE_ACCOUNT no es JSON valido: {e}')
        sys.exit(1)
    cred = credentials.Certificate(sa_data)
    firebase_admin.initialize_app(cred)
    return firestore.client()


def _vigente(pedido):
    """Falso si está cancelado, entero o línea por línea. Ante la duda, vigente."""
    if pedido.get('stage') == 'cancelled':
        return False
    lineas = pedido.get('lines') or []
    return not lineas or any(l.get('state') != 'cancelled' for l in lineas)


def _abierta(orden):
    """Mismo criterio que la app (src/pure/waitlist-filter.js)."""
    return not orden.get('closedAt') and orden.get('stage') != 'consumed'


def evaluar(pedidos, espera):
    """Sin red: recibe los documentos como dicts con 'id' y devuelve lo que hay que revisar."""
    por_orden = {}
    for p in pedidos:
        if p.get('orderNumber') not in (None, '') and _vigente(p):
            por_orden.setdefault(str(p['orderNumber']), []).append(p)
    abiertas = [w for w in espera if _abierta(w)]
    return {
        'duplicados': [(n, ps) for n, ps in por_orden.items() if len(ps) > 1],
        'abiertas_con_pedido': [w for w in abiertas if str(w.get('orderNumber')) in por_orden],
        'abiertas': len(abiertas),
        'cerradas': len(espera) - len(abiertas),
    }


def main():
    print('===== Control de lista de espera y pedidos =====\n')
    db = init_firestore()

    def leer(coleccion):
        return [{**(d.to_dict() or {}), 'id': d.id} for d in db.collection(coleccion).stream()]

    pedidos = leer('pedidos')
    r = evaluar(pedidos, leer('revision_waitlist'))
    print(f'Pedidos: {len(pedidos)}')
    print(f'Lista de espera: {r["abiertas"]} abiertas, {r["cerradas"]} cerradas\n')

    for orden, ps in r['duplicados']:
        print(f'⚠️  ORDEN {orden}: {len(ps)} pedidos vigentes')
        for p in ps:
            sap = (p.get('transferidoSAP') or {}).get('docNum') or '(no SAP)'
            print(f'      - id={p["id"]} cliente={priv(p.get("clientName"))} SAP={sap}')
    for w in r['abiertas_con_pedido']:
        print(f'⚠️  ORDEN {w["orderNumber"]}: sigue abierta en espera (id={w["id"]}) y ya tiene pedido')

    total = len(r['duplicados']) + len(r['abiertas_con_pedido'])
    if total:
        print(f'\n{total} para revisar a mano, una por una. No borrar en lote.')
        sys.exit(2)
    print('✅ Todo en orden')


if __name__ == '__main__':
    main()
