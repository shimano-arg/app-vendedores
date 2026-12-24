"""Qué puede quedar a la vista cuando un script corre en GitHub Actions.

El repositorio es público: cualquiera puede leer el registro de las corridas y
bajar los archivos que suben. Nada de clientes, costos ni ventas ahí.
"""

import os


class _Oculto(str):
    """Acepta cualquier formato (':,.0f', ':>10') sin romper el script."""

    def __format__(self, _formato):
        return str(self)


def priv(valor):
    """Dato privado: en GitHub sale '[oculto]'; en una PC se ve completo."""
    return _Oculto('[oculto]') if os.environ.get('GITHUB_ACTIONS') == 'true' else valor
