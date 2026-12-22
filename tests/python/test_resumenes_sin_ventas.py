"""Tests de _resumenes_sin_ventas (sap_snapshot: meses que quedaron sin ventas).

Correr con:
  python tests/python/test_resumenes_sin_ventas.py
"""
import os
import unittest


def _load_fn():
    path = os.path.join(os.path.dirname(__file__), '..', '..', 'scripts', 'sync_sap_to_bigquery.py')
    with open(path, encoding='utf-8') as f:
        source = f.read()
    rest = source[source.index('def _resumenes_sin_ventas('):]
    ns = {}
    exec(rest[:rest.index('\ndef ', 10)], ns)
    return ns['_resumenes_sin_ventas']


def _r(mes, importe=10, anio=2026):
    return {'anio': anio, 'mes': mes, 'importeLineasArsNeto': importe}


class TestResumenesSinVentas(unittest.TestCase):
    def test_solo_meses_cerrados_sin_ventas_y_con_importe(self):
        guardados = {
            'ANA_2026_01': _r(1),            # quedó sin ventas: a cero
            'ANA_2026_02': _r(2),            # se acaba de escribir
            'ANA_2026_03': _r(3, importe=0),  # ya está en cero
            'ANA_2026_12': _r(12),           # mes en curso: lo cuida la función
            'ANA_2025_05': _r(5, anio=2025),  # otro año: no se toca
        }
        self.assertEqual(_load_fn()(guardados, {'ANA_2026_02'}, 2026, 12), ['ANA_2026_01'])


if __name__ == '__main__':
    unittest.main()
