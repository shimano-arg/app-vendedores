"""Tests de la partición en la carga completa (mejora de velocidad 2).

La carga completa hace WRITE_TRUNCATE. Si la tabla destino está particionada
y la carga no repite la partición, BigQuery la rechaza y se corta todo el
sync. Por eso la carga copia la partición y el agrupamiento que ya tenga la
tabla.

Correr con:
  python tests/python/test_bq_particion.py
"""
import os
import sys
import unittest
from types import SimpleNamespace

SCRIPTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'scripts')
sys.path.insert(0, SCRIPTS)

import bq_particion as bp  # noqa: E402


def config():
    return SimpleNamespace(time_partitioning=None, range_partitioning=None, clustering_fields=None)


class CopiarParticion(unittest.TestCase):
    def test_tabla_particionada_y_agrupada_se_repite(self):
        particion = object()
        tabla = SimpleNamespace(time_partitioning=particion, range_partitioning=None,
                                clustering_fields=['doc_entry'])
        c = bp.copiar_particion(config(), tabla)
        self.assertIs(c.time_partitioning, particion)
        self.assertEqual(c.clustering_fields, ['doc_entry'])

    def test_tabla_sin_particion_queda_como_hoy(self):
        tabla = SimpleNamespace(time_partitioning=None, range_partitioning=None, clustering_fields=None)
        c = bp.copiar_particion(config(), tabla)
        self.assertIsNone(c.time_partitioning)
        self.assertIsNone(c.clustering_fields)

    def test_tabla_que_no_existe_queda_como_hoy(self):
        c = bp.copiar_particion(config(), None)
        self.assertIsNone(c.time_partitioning)
        self.assertIsNone(c.clustering_fields)

    def test_tabla_destino_lee_y_si_falla_devuelve_none(self):
        class Cliente:
            def get_table(self, _):
                raise RuntimeError('404 Not found')
        self.assertIsNone(bp.tabla_destino(Cliente(), 'p.d.t'))
        tabla = object()
        self.assertIs(bp.tabla_destino(SimpleNamespace(get_table=lambda _: tabla), 'p.d.t'), tabla)

    def test_load_to_bq_usa_la_particion_de_la_tabla(self):
        src = open(os.path.join(SCRIPTS, 'sync_sap_to_bigquery.py'), encoding='utf-8').read()
        cuerpo = src[src.index('def load_to_bq('):src.index('def reemplazar_en_bq(')]
        self.assertIn('copiar_particion(job_config, tabla_destino(bq_client, table_id))', cuerpo)


if __name__ == '__main__':
    unittest.main()
