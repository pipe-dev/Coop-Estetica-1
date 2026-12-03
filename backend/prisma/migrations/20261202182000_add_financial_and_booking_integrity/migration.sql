-- AlterTable
ALTER TABLE "Appointment" ADD COLUMN IF NOT EXISTS "serviceIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "CashSession" ADD COLUMN IF NOT EXISTS "expectedCash" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "appointmentId" TEXT;

-- AlterTable
ALTER TABLE "PayrollRecord" ADD COLUMN IF NOT EXISTS "advancesDeducted" DOUBLE PRECISION DEFAULT 0;
ALTER TABLE "PayrollRecord" ADD COLUMN IF NOT EXISTS "paymentMethod" TEXT DEFAULT 'Efectivo';

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Transaction_appointmentId_key" ON "Transaction"("appointmentId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PayrollRecord_specialistId_authorizedAt_idx" ON "PayrollRecord"("specialistId", "authorizedAt");
