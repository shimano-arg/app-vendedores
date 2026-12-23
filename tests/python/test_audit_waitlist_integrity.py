"""El control de la lista de espera avisa solo de problemas reales.

Datos inventados. Stdlib only (python3 tests/python/test_*.py).
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))

from audit_waitlist_integrity import evaluar  # noqa: E402


def pedido(id_, orden, stage='confirmed', lineas=('confirmed',)):
    return {'id': id_, 'orderNumber': orden, 'stage': stage, 'lines': [{'state': s} for s in lineas]}


class Evaluar(unittest.TestCase):
    def test_orden_ya_usada_no_es_alerta(self):
        # La app conserva a propósito la orden consumida, junto a su pedido.
        espera = [{'id': 'w1', 'orderNumber': 1, 'stage': 'consumed', 'closedAt': 'x'}]
        r = evaluar([pedido('p1', 1)], espera)
        self.assertEqual((r['duplicados'], r['abiertas_con_pedido']), ([], []))
        self.assertEqual((r['abiertas'], r['cerradas']), (0, 1))

    def test_cerrada_sin_stage_tampoco(self):
        r = evaluar([pedido('p1', 1)], [{'id': 'w1', 'orderNumber': 1, 'closedAt': 'x'}])
        self.assertEqual(r['abiertas_con_pedido'], [])

    def test_orden_abierta_con_pedido_vigente_es_alerta(self):
        # Se puede volver a confirmar y duplicar el pedido. El número puede ser texto o entero.
        r = evaluar([pedido('p1', '5')], [{'id': 'w1', 'orderNumber': 5}])
        self.assertEqual([w['id'] for w in r['abiertas_con_pedido']], ['w1'])

    def test_orden_abierta_con_pedido_cancelado_no(self):
        r = evaluar([pedido('p1', 5, stage='cancelled')], [{'id': 'w1', 'orderNumber': 5}])
        self.assertEqual(r['abiertas_con_pedido'], [])

    def test_dos_pedidos_vigentes_es_alerta(self):
        r = evaluar([pedido('a', 7), pedido('b', 7)], [])
        self.assertEqual([(n, len(ps)) for n, ps in r['duplicados']], [('7', 2)])

    def test_duplicado_ya_cancelado_no(self):
        por_stage = [pedido('a', 7), pedido('b', 7, stage='cancelled')]
        por_lineas = [pedido('a', 8), pedido('b', 8, lineas=('cancelled', 'cancelled'))]
        self.assertEqual(evaluar(por_stage + por_lineas, [])['duplicados'], [])

    def test_pedido_sin_lineas_cuenta_como_vigente(self):
        # Ante la duda, avisar.
        r = evaluar([pedido('a', 9), pedido('b', 9, lineas=())], [])
        self.assertEqual(len(r['duplicados']), 1)

    def test_sin_numero_se_ignora(self):
        r = evaluar([pedido('a', None), pedido('b', '')], [{'id': 'w', 'orderNumber': None}])
        self.assertEqual((r['duplicados'], r['abiertas_con_pedido']), ([], []))


if __name__ == '__main__':
    unittest.main()
