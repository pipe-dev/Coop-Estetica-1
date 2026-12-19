-- La migracion de Fase 3 agrego "deletedAt" a todas las tablas menos a "Service",
-- aunque el codigo ya filtraba por esa columna: /api/services respondia error 500.
ALTER TABLE "Service" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
