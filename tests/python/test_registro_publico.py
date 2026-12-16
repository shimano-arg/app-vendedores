"""El repositorio es público: ni registros ni archivos con datos privados."""

import ast
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

RAIZ = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(RAIZ / 'scripts'))

from mandar_archivos import armar  # noqa: E402
from registro_publico import priv  # noqa: E402

WORKFLOWS = sorted((RAIZ / '.github' / 'workflows').glob('*.yml'))
# Solo registros técnicos de pruebas y despliegue, sin datos de la empresa.
PUEDEN_SUBIR = {
    'deploy-functions-rules.yml',
    'f8-e2e-emulator.yml',
    'modern-pg-assertions.yml',
    'test-modern.yml',
}
PRIVADO = re.compile(
    r'client_?name|card_?name|card_?code|\bcliente\b|fantasia|comercio|provincia|localid|locality'
    r'|owner_?(email|vendor|name)|displayName|\btotales\b|target_ars|total_ars|_originalPrecio'
    r'|subject|check_number|doc_?total|monto'
    r'|(hoy|mes|ano)(_total|Ars)|\bsample\b|existing_fant|bp_name|excel_name|\bhint\b|\b(data|first)\.get\(k|\bSEARCH\b',
    re.I,
)


def scripts_de_workflows():
    nombres = set()
    for w in WORKFLOWS:
        nombres |= set(re.findall(r'python (scripts/[\w/]+\.py)', w.read_text(encoding='utf-8')))
    return sorted(n for n in nombres if (RAIZ / n).exists())


def datos_sin_ocultar(fuente):
    """Líneas con print/log que muestran un dato privado sin pasar por priv()."""

    def revisar(nodo):
        if isinstance(nodo, ast.Call) and getattr(nodo.func, 'id', '') in ('priv', 'len'):
            return False
        if isinstance(nodo, ast.FormattedValue) and not isinstance(
            nodo.value, (ast.Call, ast.JoinedStr)
        ):
            return bool(PRIVADO.search(ast.unparse(nodo.value)))
        if isinstance(nodo, ast.Call) and PRIVADO.search(ast.unparse(nodo.func)):
            return True
        if isinstance(nodo, ast.Call) and getattr(nodo.func, 'attr', '') == 'get':
            return any(PRIVADO.search(ast.unparse(a)) for a in nodo.args)
        return any(revisar(h) for h in ast.iter_child_nodes(nodo))

    def importe_suelto(nodo):
        """Un '$' pegado a un valor que no pasa por priv()."""
        if not isinstance(nodo, ast.JoinedStr):
            return any(importe_suelto(h) for h in ast.iter_child_nodes(nodo))
        for antes, valor in zip(nodo.values, nodo.values[1:]):
            if isinstance(antes, ast.Constant) and str(antes.value).rstrip().endswith('$'):
                if isinstance(valor, ast.FormattedValue) and revisar_importe(valor.value):
                    return True
        return False

    def revisar_importe(valor):
        return not (isinstance(valor, ast.Call) and getattr(valor.func, 'id', '') == 'priv')

    malas = []
    for n in ast.walk(ast.parse(fuente)):
        if isinstance(n, ast.Call) and getattr(n.func, 'id', '') in ('print', 'log'):
            if any(revisar(a) or importe_suelto(a) for a in n.args):
                malas.append(n.lineno)
    return malas


class RegistroPublico(unittest.TestCase):
    def test_priv_oculta_solo_en_github(self):
        with mock.patch.dict(os.environ, {'GITHUB_ACTIONS': 'true'}):
            self.assertEqual(priv('CLIENTE UNO'), '[oculto]')
            self.assertEqual(f'{priv(1234.5):,.0f} {priv(1)!r}', "[oculto] '[oculto]'")
        with mock.patch.dict(os.environ, {'GITHUB_ACTIONS': ''}):
            self.assertEqual(priv('CLIENTE UNO'), 'CLIENTE UNO')

    def test_el_control_detecta_un_dato_suelto(self):
        self.assertEqual(datos_sin_ocultar("log(f'x {cardname!r}')"), [1])
        self.assertEqual(datos_sin_ocultar("print(f'{p.get(\"clientName\")}')"), [1])
        self.assertEqual(datos_sin_ocultar("log(f'x {priv(cardname)}')"), [])
        self.assertEqual(datos_sin_ocultar("log(f'mes: ${x:,.0f}')"), [1])

    def test_ningun_script_de_github_imprime_datos_privados(self):
        for nombre in scripts_de_workflows():
            with self.subTest(nombre):
                fuente = (RAIZ / nombre).read_text(encoding='utf-8')
                self.assertEqual(datos_sin_ocultar(fuente), [])

    def test_solo_procesos_tecnicos_suben_archivos(self):
        suben = {w.name for w in WORKFLOWS if 'upload-artifact' in w.read_text(encoding='utf-8')}
        self.assertEqual(suben - PUEDEN_SUBIR, set())

    def test_mail_con_adjunto(self):
        with tempfile.TemporaryDirectory() as d:
            ruta = os.path.join(d, 'datos.csv')
            Path(ruta).write_text('a,b\n', encoding='utf-8')
            msg = armar('Prueba', [ruta], 'a@example.com', 'b@example.com')
        self.assertEqual([p.get_filename() for p in msg.iter_attachments()], ['datos.csv'])


if __name__ == '__main__':
    unittest.main()
