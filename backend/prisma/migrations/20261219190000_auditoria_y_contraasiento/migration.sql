-- 1. AUDITORIA
-- Quien entra con PIN ("admin-owner", "staff-admin-servicios"...) no es una fila de "User".
-- La llave foranea rechazaba cada registro de auditoria y, con el, la operacion completa:
-- abrir/cerrar caja, gastos, anticipos, nomina y anulaciones respondian error 400.
ALTER TABLE "SecurityAuditLog" DROP CONSTRAINT IF EXISTS "SecurityAuditLog_userId_fkey";
ALTER TABLE "SecurityAuditLog" ADD COLUMN IF NOT EXISTS "userName" TEXT;
CREATE INDEX IF NOT EXISTS "SecurityAuditLog_timestamp_idx" ON "SecurityAuditLog"("timestamp");

-- 2. CONTRA-ASIENTO
-- "appointmentId" es unico (evita cobrar dos veces la misma cita), asi que el contra-asiento
-- no puede repetirlo. Se enlaza con el cobro original por "reversalOfId", tambien unico:
-- un cobro solo se puede anular una vez.
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "reversalOfId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Transaction_reversalOfId_key" ON "Transaction"("reversalOfId");
ALTER TABLE "Transaction" DROP CONSTRAINT IF EXISTS "Transaction_reversalOfId_fkey";
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_reversalOfId_fkey"
  FOREIGN KEY ("reversalOfId") REFERENCES "Transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 3. SUPABASE: esta tabla se creo sin RLS y quedaba legible desde la API publica de Supabase.
-- El backend entra como propietario de la tabla, asi que no le afecta.
ALTER TABLE "IdempotencyKey" ENABLE ROW LEVEL SECURITY;
