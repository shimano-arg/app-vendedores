-- ============================================================
-- 041_pedidos_commit_version.sql
-- R24 P11.G — Optimistic lock para confirm pedido.
--
-- Problema detectado en P10.G #34 (MISMATCH critico):
--   Dos confirm concurrentes del mismo pedido en fixture-mode duplican
--   `reservado` en stock_snapshots porque falta el equivalente del
--   `_commitVersion + runTransaction` legacy. Legacy serializa con
--   runTransaction (Firestore); el repo moderno fixture no tiene lock
--   equivalente, asi que dos awaits concurrentes leen state=pending,
--   ambos reservan stock, ambos marcan confirmed. En DB-mode el
--   SELECT ... FOR UPDATE del repo sirve de serializacion fila a fila,
--   pero para preservar paridad con legacy y dar semantica explicita
--   de "optimistic lock con conflict" se agrega la columna.
--
-- Solucion:
--   ALTER TABLE pedidos ADD COLUMN commit_version BIGINT NOT NULL
--   DEFAULT 0. El repo moderno al confirmar:
--     UPDATE pedidos SET state='confirmed', confirmed_at=NOW(),
--                        commit_version = commit_version + 1
--     WHERE id = $1 AND commit_version = $expected
--     RETURNING ...;
--   Si RETURNING vacio -> conflicto (otro worker avanzo la version).
--
-- Compatibilidad:
--   Se agrega con DEFAULT 0 asi todos los pedidos historicos arrancan
--   en version 0. Un cliente que no envie expectedVersion recibe el
--   comportamiento idempotente actual (read-then-update) pero mediado
--   por el UPDATE condicional que falla ante concurrencia real.
--
-- Reverse migration (documentada, NO ejecutable):
--   ALTER TABLE pedidos DROP COLUMN commit_version;
--   -- Riesgo: perder la proteccion contra confirms concurrentes.
--   -- Solo para rollback durante desarrollo. En PROD se preserva.
--
-- Idempotente (ADD COLUMN IF NOT EXISTS).
-- ============================================================

ALTER TABLE pedidos
  ADD COLUMN IF NOT EXISTS commit_version BIGINT NOT NULL DEFAULT 0;

-- Documentacion inline (self-documenting schema).
COMMENT ON COLUMN pedidos.commit_version IS
  'R24 P11.G — Optimistic lock version. Incrementa en cada transicion de '
  'state (confirm/cancel). UPDATE condicionado a WHERE commit_version=$expected '
  'devuelve RETURNING vacio si otro worker avanzo la version.';
