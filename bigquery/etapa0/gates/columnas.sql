-- Columnas de la vista @vista: nombre, tipo y orden (se compara antes y después).
SELECT ordinal_position, column_name, data_type
FROM `app-vendedores-shimano.shimano_app.INFORMATION_SCHEMA.COLUMNS`
WHERE table_name = @vista ORDER BY ordinal_position
