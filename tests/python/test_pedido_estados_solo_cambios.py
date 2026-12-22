"""El estado SAP de un pedido se guarda solo si cambió.

Correr con:
  python tests/python/test_pedido_estados_solo_cambios.py
"""
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

# Sin red ni credenciales: las librerías externas se simulan.
SIMULADAS = [
    'requests', 'requests.exceptions', 'urllib3', 'urllib3.exceptions',
    'firebase_admin', 'google', 'google.cloud', 'google.oauth2',
]
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
with patch.dict(sys.modules, {m: MagicMock() for m in SIMULADAS}):
    import sync_sap_to_bigquery as sync  # noqa: E402

FILA = {
    'sq_doc_entry': 1, 'sq_doc_num': 100, 'sq_status': 'bost_Close', 'sq_cancelled': 'tNO',
    'so_doc_entry': 2, 'so_doc_num': 200, 'so_status': 'bost_Open',
    'dn_doc_entry': None, 'dn_doc_num': None, 'dn_status': None,
    'inv_doc_entry': 3, 'inv_doc_num': 300, 'inv_doc_total': 500.0,
    'inv_paid_to_date': 0.0, 'inv_status': 'bost_Open', 'estado': 'FACTURADO',
}


def correr(pedido, fila=FILA):
    """Corre la sincronización sobre un pedido y devuelve lo que escribió."""
    bq = MagicMock()
    bq.query.return_value.result.return_value = [fila]
    doc = MagicMock()
    doc.to_dict.return_value = pedido
    db = MagicMock()
    db.collection.return_value.stream.return_value = [doc]
    total = sync.sync_pedido_estados_to_firestore(bq, db)
    escritos = [c.args[1] for c in db.batch.return_value.update.call_args_list]
    assert total == len(escritos)
    return escritos


def pedido_guardado():
    escrito = correr({'transferidoSAP': {'docNum': '100'}})[0]
    return {'transferidoSAP': {'docNum': '100'}, **escrito}


class SoloSiCambia(unittest.TestCase):
    def test_pedido_sin_estado_se_escribe(self):
        escrito = correr({'transferidoSAP': {'docNum': '100'}})
        self.assertEqual([e['sapEstado'] for e in escrito], ['FACTURADO'])
        self.assertEqual(escrito[0]['sapEstadoDetalles']['invoiceDocNum'], 300)
        self.assertIn('sapEstadoUpdatedAt', escrito[0])

    def test_pedido_igual_no_se_escribe(self):
        self.assertEqual(correr(pedido_guardado()), [])

    def test_cambia_el_estado_se_escribe(self):
        nueva = {**FILA, 'estado': 'COBRADO_COMPLETO'}
        self.assertEqual([e['sapEstado'] for e in correr(pedido_guardado(), nueva)], ['COBRADO_COMPLETO'])

    def test_cambia_solo_un_detalle_se_escribe(self):
        nueva = {**FILA, 'dn_doc_num': 400}
        self.assertEqual([e['sapEstadoDetalles']['dnDocNum'] for e in correr(pedido_guardado(), nueva)], [400])

    def test_falta_un_detalle_guardado_se_escribe(self):
        viejo = pedido_guardado()
        viejo['sapEstadoDetalles'] = {k: v for k, v in viejo['sapEstadoDetalles'].items() if k != 'dnDocNum'}
        self.assertEqual(len(correr(viejo)), 1)


if __name__ == '__main__':
    unittest.main()
