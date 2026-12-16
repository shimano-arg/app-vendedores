"""Lógica del modo "novedades" de sync_sap_to_bigquery.py (sin dependencias).

SAP no siempre actualiza UpdateDate: una orden facturada o una factura cobrada
pueden conservar la fecha vieja. Por eso no alcanza con pedir lo modificado.
Se trae:
  1. lo modificado en los últimos días,
  2. todo lo que está abierto en SAP (ahí cambian saldos y pendientes),
  3. lo que en BigQuery figura abierto y no vino en 1 ni 2: ya se cerró.

Lo que se escapa (un documento cerrado que cambia sin fecha nueva, un pago
viejo anulado, un documento borrado) lo corrige la recarga completa nocturna.
"""

from datetime import datetime, timedelta, timezone

ART = timezone(timedelta(hours=-3))
# Cubre un fin de semana sin corridas de novedades aunque falle la completa.
DIAS_MODIFICADOS = 4
DIAS_PAGOS = 10
POR_GRUPO = 20


def desde_fecha(ahora: datetime, dias: int) -> str:
    return (ahora.astimezone(ART) - timedelta(days=dias)).strftime('%Y-%m-%d')


def filtro_documentos(ahora: datetime, doc_desde: str) -> str:
    modificado = desde_fecha(ahora, DIAS_MODIFICADOS)
    return (
        f"(UpdateDate ge '{modificado}' or DocumentStatus eq 'bost_Open')"
        f" and DocDate ge '{doc_desde}'"
    )


def filtro_pagos(ahora: datetime, ultimo_doc_entry: int) -> str:
    """Los pagos no tienen fecha de modificación: por número y por fecha."""
    return f"DocEntry gt {int(ultimo_doc_entry)} or DocDate ge '{desde_fecha(ahora, DIAS_PAGOS)}'"


def traer_documentos(traer, abiertos_en_bq, ahora: datetime, doc_desde: str) -> list:
    """`traer(filtro)` devuelve los documentos de SAP que cumplen el filtro."""
    docs = {d['DocEntry']: d for d in traer(filtro_documentos(ahora, doc_desde))}
    cerrados = sorted(set(abiertos_en_bq) - set(docs))
    for i in range(0, len(cerrados), POR_GRUPO):
        grupo = cerrados[i:i + POR_GRUPO]
        for d in traer(' or '.join(f'DocEntry eq {int(n)}' for n in grupo)):
            docs[d['DocEntry']] = d
    return list(docs.values())


def sql_reemplazo(tabla: str, stage: str, columnas: list, clave: str, hay_filas: bool) -> str:
    """Borra las filas de @claves y pone las nuevas, todo o nada."""
    cols = ', '.join(f'`{c}`' for c in columnas)
    insertar = f'INSERT INTO `{tabla}` ({cols}) SELECT {cols} FROM `{stage}`;' if hay_filas else ''
    return '\n'.join(filter(None, [
        'BEGIN TRANSACTION;',
        f'DELETE FROM `{tabla}` WHERE `{clave}` IN UNNEST(@claves);',
        insertar,
        'COMMIT TRANSACTION;',
    ]))
