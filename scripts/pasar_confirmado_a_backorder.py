"""Devuelve a backorder, o cancela, unidades confirmadas de más en un pedido.

Para pedidos que ya están en SAP, donde la app no deja editar renglones.
Simula por defecto. No toca SAP ni crea o borra pedidos: solo cambia renglones.

Cada corrección: pedido:producto:confirmadas:backorder:pasar, separadas por coma.
Con ":cancelar" al final, esas unidades se cancelan en vez de ir a backorder.
"confirmadas" y "backorder" son las unidades abiertas esperadas; si el pedido
cambió y ya no coinciden, no se escribe nada.

En GitHub se leen del evento y no de una variable, para que no queden a la
vista en el registro. En una PC: variable CORRECCIONES.

Uso: python scripts/pasar_confirmado_a_backorder.py --project <id>
     (agregar --apply --confirm-project=<id> para escribir)
"""

import json
import os
import sys
from datetime import datetime, timezone

from _lib.script_guard import decode_sa_json, guard


def leer_correcciones(texto):
    salida = []
    for parte in filter(None, (p.strip() for p in (texto or '').split(','))):
        campos = [c.strip() for c in parte.split(':')]
        cancelar = campos[5:] == ['cancelar']
        if len(campos) != 5 + cancelar or not campos[0] or not campos[1] or '/' in campos[0]:
            raise ValueError('formato: pedido:producto:confirmadas:backorder:pasar[:cancelar]')
        conf, bo, pasar = (int(c) for c in campos[2:5])
        if bo < 0 or not 0 < pasar <= conf:
            raise ValueError('cantidades inválidas')
        salida.append((campos[0], campos[1].upper(), conf, bo, pasar, cancelar))
    if not salida:
        raise ValueError('no hay correcciones')
    if len({c[:2] for c in salida}) != len(salida):
        raise ValueError('hay un producto repetido para el mismo pedido')
    return salida


def _abiertas(linea):
    valor = linea.get('qtyOpen')
    return valor if valor is not None else (linea.get('qty') or 0)


def corregir(pedido, sku, conf, bo, pasar, cancelar, ahora):
    """Devuelve los renglones corregidos. Lanza ValueError si algo no coincide.

    No mueve renglones de lugar: otros pedidos los referencian por posición.
    """
    if pedido.get('closedAt'):
        raise ValueError('el pedido está cerrado')
    lineas = [dict(x) for x in pedido.get('lines') or []]

    def del_sku(estado):
        return [
            x
            for x in lineas
            if str(x.get('code') or '').upper() == sku
            and x.get('state') == estado
            and _abiertas(x) > 0
        ]

    confirmadas, backorder = del_sku('confirmed'), del_sku('BO')
    hoy = (sum(map(_abiertas, confirmadas)), sum(map(_abiertas, backorder)))
    if hoy != (conf, bo):
        raise ValueError(f'esperaba {conf} confirmadas y {bo} en backorder, hay {hoy[0]} y {hoy[1]}')
    if any(x.get('asigRefs') or x.get('enTransito') for x in confirmadas):
        raise ValueError('tiene stock asignado o en tránsito: corregir a mano')

    falta = pasar
    for x in reversed(confirmadas):
        if not falta:
            break
        abiertas = _abiertas(x)
        if cancelar:
            mover = min(abiertas, falta)
            x.update(
                qtyOpen=abiertas - mover,
                qtyCancelled=(x.get('qtyCancelled') or 0) + mover,
                cancelledAt=ahora,
                cancelledBy='scripts/pasar_confirmado_a_backorder.py',
            )
            if not x['qtyOpen']:
                # Con una parte facturada queda 'invoiced', como en la
                # sincronización de facturas.
                if x.get('qtyInvoiced'):
                    x['state'] = 'invoiced'
                else:
                    x.update(state='cancelled', closedReason='recorte_confirmado')
            falta -= mover
            continue
        marca = {'backorderCorregidoAt': ahora}
        if abiertas <= falta and abiertas == x.get('qty'):
            # Renglón entero sin facturar: cambia de estado.
            x.update(state='BO', asigAt=None, **marca)
            falta -= abiertas
            continue
        mover = min(abiertas, falta)
        nueva = {
            **x,
            'qty': mover,
            'qtyOpen': mover,
            'qtyInvoiced': 0,
            'qtyCancelled': 0,
            'qtyRecycled': 0,
            'state': 'BO',
            'asigAt': None,
            **marca,
        }
        x.update(qty=x['qty'] - mover, qtyOpen=abiertas - mover, **marca)
        if not x['qtyOpen'] and (x.get('qtyInvoiced') or 0) >= x['qty']:
            x['state'] = 'invoiced'
        lineas.append(nueva)
        falta -= mover
    return lineas


def aplicar(db, transaccional, correcciones, escribir, ahora, log):
    """Una transacción por pedido. Devuelve cuántas correcciones fallaron."""
    por_pedido = {}
    # Una clave por corrida: el respaldo de una corrección no pisa el anterior.
    respaldo = '_backfill.confirmado_corregido_' + ''.join(c for c in ahora[:19] if c.isdigit())
    for n, c in enumerate(correcciones, 1):
        por_pedido.setdefault(c[0], []).append((n, c))
    errores = 0

    for pedido_id, grupo in por_pedido.items():
        ref = db.collection('pedidos').document(pedido_id)

        @transaccional
        def en_tx(tx):
            snap = ref.get(transaction=tx)
            if not snap.exists:
                raise ValueError('el pedido no existe')
            pedido = snap.to_dict()
            lineas = pedido.get('lines') or []
            for _, (_, *datos) in grupo:
                lineas = corregir({**pedido, 'lines': lineas}, *datos, ahora)
            if escribir:
                tx.update(
                    ref,
                    {
                        'lines': lineas,
                        respaldo: {
                            'at': ahora,
                            'by': 'scripts/pasar_confirmado_a_backorder.py',
                            'previousValues': {'lines': pedido['lines']},
                        },
                    },
                )

        try:
            en_tx(db.transaction())
        except ValueError as e:
            errores += len(grupo)
            log(f'Corrección {", ".join(str(n) for n, _ in grupo)}: NO se puede, {e}')
            continue
        for n, (_, _, conf, bo, pasar, cancelar) in grupo:
            destino = f'se cancelan {pasar}' if cancelar else f'backorder {bo} -> {bo + pasar}'
            log(f'Corrección {n}: confirmadas {conf} -> {conf - pasar}, {destino}')
    return errores


def _texto():
    evento = os.environ.get('GITHUB_EVENT_PATH')
    if os.environ.get('GITHUB_ACTIONS') == 'true' and evento:
        with open(evento, encoding='utf-8') as f:
            return (json.load(f).get('inputs') or {}).get('correcciones')
    return os.environ.get('CORRECCIONES')


def _solo_bloqueos(mensaje):
    # El cartel del control incluye la cuenta de servicio: no va al registro.
    if 'BLOQUEADO' in mensaje:
        print(mensaje, file=sys.stderr, flush=True)


def main():
    destino = guard(requires_write=True, log=_solo_bloqueos)
    correcciones = leer_correcciones(_texto())

    import firebase_admin
    from firebase_admin import credentials, firestore

    sa = json.loads(decode_sa_json(os.environ['FIREBASE_SERVICE_ACCOUNT']))
    firebase_admin.initialize_app(credentials.Certificate(sa), {'projectId': destino.project})
    db = firestore.client()
    ahora = datetime.now(timezone.utc).isoformat()

    # Primero se prueba todo sin escribir: o están todas bien, o no se toca nada.
    print('Simulación:', flush=True)
    if aplicar(db, firestore.transactional, correcciones, False, ahora, print):
        sys.exit('Hay correcciones que no se pueden hacer. No se escribió nada.')
    if not destino.apply:
        print('Solo simulación: no se escribió nada.')
        return
    print('Aplicando:', flush=True)
    if aplicar(db, firestore.transactional, correcciones, True, ahora, print):
        sys.exit('Alguna corrección no se aplicó.')


if __name__ == '__main__':
    main()
