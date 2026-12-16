"""Corrección de renglones confirmados de más. Datos inventados."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))

from pasar_confirmado_a_backorder import aplicar, corregir, leer_correcciones  # noqa: E402

AHORA = '2026-01-01T00:00:00+00:00'


def linea(estado, qty, abiertas=None, facturadas=0, code='SKU-A', **extra):
    return {
        'code': code,
        'state': estado,
        'qty': qty,
        'qtyOpen': qty if abiertas is None else abiertas,
        'qtyInvoiced': facturadas,
        'qtyCancelled': 0,
        'precio': 10,
        **extra,
    }


def abiertas(lineas, estado, code='SKU-A'):
    return [x['qtyOpen'] for x in lineas if x['state'] == estado and x['code'] == code]


class Corregir(unittest.TestCase):
    def probar(self, lineas, *cantidades, modo=''):
        antes = [dict(x) for x in lineas]
        nuevas = corregir({'lines': lineas}, 'SKU-A', *cantidades, modo, AHORA)
        self.assertEqual(lineas, antes, 'no modifica el original')
        canceladas = cantidades[2] if modo else 0
        for campo, cambio in (
            ('qty', 0),
            ('qtyInvoiced', 0),
            ('qtyOpen', -canceladas),
            ('qtyCancelled', canceladas),
        ):
            self.assertEqual(
                sum(x[campo] for x in nuevas), sum(x[campo] for x in antes) + cambio, campo
            )
        for x in nuevas:
            self.assertEqual(x['qty'], x['qtyOpen'] + x['qtyInvoiced'] + x['qtyCancelled'])
        self.assertEqual([x['code'] for x in nuevas[: len(antes)]], [x['code'] for x in antes])
        return nuevas

    def test_pasa_los_dos_renglones(self):
        n = self.probar([linea('confirmed', 1), linea('confirmed', 1), linea('BO', 8)], 2, 8, 2)
        self.assertEqual(abiertas(n, 'confirmed'), [])
        self.assertEqual(abiertas(n, 'BO'), [1, 1, 8])

    def test_no_toca_lo_facturado_ni_otros_productos(self):
        otro = linea('confirmed', 5, code='SKU-B')
        n = self.probar(
            [linea('invoiced', 3, 0, 3), linea('confirmed', 3), linea('BO', 4), otro], 3, 4, 3
        )
        self.assertEqual(n[0], linea('invoiced', 3, 0, 3))
        self.assertEqual(n[3], otro)
        self.assertEqual(abiertas(n, 'BO'), [3, 4])

    def test_parte_un_renglon_y_agrega_al_final(self):
        n = self.probar([linea('confirmed', 5), linea('confirmed', 5), linea('BO', 2)], 10, 2, 3)
        self.assertEqual(abiertas(n, 'confirmed'), [5, 2])
        self.assertEqual(abiertas(n, 'BO'), [2, 3])

    def test_renglon_facturado_en_parte_conserva_lo_facturado(self):
        n = self.probar([linea('confirmed', 7, 4, 3)], 4, 0, 4)
        self.assertEqual((n[0]['qty'], n[0]['qtyOpen'], n[0]['qtyInvoiced']), (3, 0, 3))
        self.assertEqual(n[0]['state'], 'invoiced')
        self.assertEqual(abiertas(n, 'BO'), [4])

    def test_cancela_facturado_en_parte_y_renglon_entero(self):
        n = self.probar(
            [linea('confirmed', 45, 35, 10), linea('confirmed', 5), linea('BO', 2)],
            *(40, 2, 40),
            modo='cancelar',
        )
        self.assertEqual([x['state'] for x in n], ['invoiced', 'cancelled', 'BO'])
        self.assertEqual([x['qtyCancelled'] for x in n], [35, 5, 0])
        self.assertEqual(n[1]['closedReason'], 'recorte_confirmado')
        self.assertEqual(n[2], linea('BO', 2))

    def test_cancela_solo_una_parte(self):
        n = self.probar([linea('confirmed', 5)], 5, 0, 2, modo='cancelar')
        self.assertEqual((n[0]['state'], n[0]['qtyOpen'], len(n)), ('confirmed', 3, 1))

    def test_cancela_backorder_sin_tocar_lo_confirmado(self):
        n = self.probar(
            [linea('confirmed', 2), linea('BO', 3), linea('BO', 4)],
            *(2, 7, 5),
            modo='cancelar-backorder',
        )
        self.assertEqual([x['state'] for x in n], ['confirmed', 'BO', 'cancelled'])
        self.assertEqual([x['qtyOpen'] for x in n], [2, 2, 0])
        self.assertEqual(n[2]['closedReason'], 'recorte_backorder')

    def test_cancela_lo_que_vino_de_stock_asignado_pero_no_en_transito(self):
        n = self.probar([linea('confirmed', 2, asigRefs=[{}])], 2, 0, 2, modo='cancelar')
        self.assertEqual((n[0]['state'], n[0]['asigRefs']), ('cancelled', [{}]))
        for estado, modo, conf, bo in (
            ('confirmed', 'cancelar', 2, 0),
            ('BO', 'cancelar-backorder', 0, 2),
        ):
            with self.subTest(modo), self.assertRaises(ValueError):
                self.probar([linea(estado, 2, enTransito=True)], conf, bo, 2, modo=modo)

    def test_frena_si_el_pedido_cambio(self):
        casos = [
            ({'lines': [linea('confirmed', 1)]}, 2, 0, 1),
            ({'lines': [linea('confirmed', 2), linea('BO', 1)]}, 2, 0, 1),
            ({'lines': [linea('confirmed', 2)], 'closedAt': AHORA}, 2, 0, 1),
            ({'lines': [linea('confirmed', 2, asigRefs=[{}])]}, 2, 0, 1),
        ]
        for pedido, *cantidades in casos:
            with self.subTest(pedido), self.assertRaises(ValueError):
                corregir(pedido, 'SKU-A', *cantidades, '', AHORA)


class Leer(unittest.TestCase):
    def test_formato(self):
        self.assertEqual(leer_correcciones('p1:sku-a:2:8:2, '), [('p1', 'SKU-A', 2, 8, 2, '')])
        self.assertEqual(
            leer_correcciones('p1:A:2:8:2:cancelar,p1:A:0:8:8:cancelar-backorder'),
            [('p1', 'A', 2, 8, 2, 'cancelar'), ('p1', 'A', 0, 8, 8, 'cancelar-backorder')],
        )
        for malo in (
            '',
            'p1:A:2:8',
            'p1:A:2:8:3',
            'p1:A:2:8:0',
            'p1:A:2:8:1:otra',
            'p1:A:2:8:cancelar',
            'p1:A:2:8:9:cancelar-backorder',
            'p1:A:-1:8:1:cancelar-backorder',
            'x/p1:A:2:8:1',
            'p:A:2:0:1,p:a:2:0:1',
            'p:A:2:0:1,p:a:2:0:1:cancelar',
        ):
            with self.subTest(malo), self.assertRaises(ValueError):
                leer_correcciones(malo)


class _Db:
    """Lo mínimo de Firestore que usa el script."""

    def __init__(self, pedidos):
        self.pedidos, self.escrituras = pedidos, []

    def collection(self, _):
        return self

    def document(self, pid):
        db = self

        class Ref:
            id, exists = pid, pid in db.pedidos

            def get(self, transaction=None):
                return self

            def to_dict(self):
                return dict(db.pedidos[pid])

        return Ref()

    def transaction(self):
        return self

    def update(self, ref, cambios):
        self.escrituras.append((ref.id, cambios))


class Aplicar(unittest.TestCase):
    def correr(self, escribir, texto='p1:SKU-A:2:0:1,p1:SKU-B:2:0:2'):
        original = [linea('confirmed', 2), linea('confirmed', 2, code='SKU-B')]
        db, salida = _Db({'p1': {'lines': original, 'clientName': 'INVENTADO'}}), []
        fallas = aplicar(
            db, lambda f: f, leer_correcciones(texto), escribir, AHORA, salida.append
        )
        return db, salida, fallas, original

    def test_simulacion_no_escribe(self):
        db, salida, fallas, _ = self.correr(False)
        self.assertEqual((db.escrituras, fallas, len(salida)), ([], 0, 2))

    def test_aplica_junto_y_guarda_lo_anterior(self):
        db, _, fallas, original = self.correr(True)
        self.assertEqual((fallas, len(db.escrituras)), (0, 1))
        cambios = db.escrituras[0][1]
        self.assertEqual(set(cambios), {'lines', '_backfill.confirmado_corregido_20260101000000'})
        self.assertEqual(abiertas(cambios['lines'], 'BO'), [1])
        self.assertEqual(abiertas(cambios['lines'], 'BO', 'SKU-B'), [2])
        previo = cambios['_backfill.confirmado_corregido_20260101000000']['previousValues']['lines']
        self.assertEqual(previo, original)

    def test_mezcla_backorder_y_cancelar(self):
        db, salida, _, _ = self.correr(True, 'p1:SKU-A:2:0:2,p1:SKU-B:2:0:2:cancelar')
        lineas = db.escrituras[0][1]['lines']
        self.assertEqual([x['state'] for x in lineas], ['BO', 'cancelled'])
        self.assertIn('se cancelan 2', salida[1])

    def test_cancela_confirmado_y_backorder_del_mismo_producto(self):
        db, salida = _Db({'p1': {'lines': [linea('confirmed', 2), linea('BO', 3)]}}), []
        textos = 'p1:SKU-A:2:3:2:cancelar,p1:SKU-A:0:3:3:cancelar-backorder'
        aplicar(db, lambda f: f, leer_correcciones(textos), True, AHORA, salida.append)
        lineas = db.escrituras[0][1]['lines']
        self.assertEqual([x['state'] for x in lineas], ['cancelled', 'cancelled'])
        self.assertEqual(salida[1], 'Corrección 2: backorder 3 -> 0, se cancelan 3')

    def test_si_una_falla_no_escribe_ese_pedido(self):
        db, _, fallas, _ = self.correr(True, 'p1:SKU-A:2:0:1,p1:SKU-B:9:0:2')
        self.assertEqual((db.escrituras, fallas), ([], 2))

    def test_el_registro_no_muestra_pedido_producto_ni_cliente(self):
        for texto in ('p1:SKU-A:2:0:1', 'p1:SKU-A:9:0:1', 'p9:SKU-A:2:0:1'):
            salida = ' '.join(self.correr(True, texto)[1])
            for dato in ('p1', 'p9', 'SKU', 'INVENTADO'):
                self.assertNotIn(dato, salida)


if __name__ == '__main__':
    unittest.main()
