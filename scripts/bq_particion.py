"""Partición y agrupamiento en la carga completa a BigQuery.

La carga completa hace WRITE_TRUNCATE. Si la tabla destino está particionada
(por ejemplo sap_invoices_raw, ver bigquery/mejoras-velocidad/) y la carga no
repite la misma partición, BigQuery la rechaza. Copiando lo que ya tiene la
tabla, la carga funciona igual antes y después de particionarla, y las tablas
sin partición quedan como hoy.
"""


def tabla_destino(bq_client, table_id):
    """La tabla destino, o None si no existe o no se puede leer."""
    try:
        return bq_client.get_table(table_id)
    except Exception:  # noqa: BLE001 - sin tabla: se carga como siempre
        return None


def copiar_particion(job_config, tabla):
    """Repite en la carga la partición y el agrupamiento de la tabla destino."""
    if tabla is None:
        return job_config
    if getattr(tabla, 'time_partitioning', None) is not None:
        job_config.time_partitioning = tabla.time_partitioning
    if getattr(tabla, 'range_partitioning', None) is not None:
        job_config.range_partitioning = tabla.range_partitioning
    if getattr(tabla, 'clustering_fields', None):
        job_config.clustering_fields = tabla.clustering_fields
    return job_config
