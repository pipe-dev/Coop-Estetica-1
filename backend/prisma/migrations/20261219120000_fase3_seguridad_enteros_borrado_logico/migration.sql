-- Fase 3: Seguridad de PIN (hash), borrado lógico y dinero como enteros (COP)
-- EJECUTAR CON RESPALDO PREVIO DE LA BASE DE DATOS

-- ----------------------------------------------------
-- 1. Hash de PINs: agregar columnas *Hash (texto plano se deja solo por retrocompatibilidad)
-- ----------------------------------------------------
ALTER TABLE "BusinessConfig" ADD COLUMN IF NOT EXISTS "servicesAdminPinHash" TEXT;
ALTER TABLE "BusinessConfig" ADD COLUMN IF NOT EXISTS "productsAdminPinHash" TEXT;
ALTER TABLE "BusinessConfig" ADD COLUMN IF NOT EXISTS "adminPinHash" TEXT;
ALTER TABLE "BusinessConfig" ADD COLUMN IF NOT EXISTS "specialistPinHash" TEXT;
ALTER TABLE "BusinessConfig" ADD COLUMN IF NOT EXISTS "telemetryPinHash" TEXT;

-- Quitar valores por defecto públicos de los PINs
ALTER TABLE "BusinessConfig" ALTER COLUMN "masterPin" DROP DEFAULT;
ALTER TABLE "BusinessConfig" ALTER COLUMN "servicesAdminPin" DROP DEFAULT;
ALTER TABLE "BusinessConfig" ALTER COLUMN "productsAdminPin" DROP DEFAULT;
ALTER TABLE "BusinessConfig" ALTER COLUMN "adminPin" DROP DEFAULT;
ALTER TABLE "BusinessConfig" ALTER COLUMN "specialistPin" DROP DEFAULT;
ALTER TABLE "BusinessConfig" ALTER COLUMN "telemetryPin" DROP DEFAULT;

-- ----------------------------------------------------
-- 2. Borrado lógico: deletedAt en tablas con historial contable
-- ----------------------------------------------------
ALTER TABLE "TeamMember" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "ServiceCategory" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "Appointment" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "CashSession" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "Transaction" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
ALTER TABLE "PayrollRecord" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);

-- ----------------------------------------------------
-- 3. Dinero como enteros (COP): Float/DOUBLE PRECISION -> Integer
--    Los valores se castean; los decimales se truncan. COP usa enteros.
-- ----------------------------------------------------
ALTER TABLE "TeamMember" ALTER COLUMN "commissionRate" TYPE integer USING "commissionRate"::integer;
ALTER TABLE "Service" ALTER COLUMN "price" TYPE integer USING "price"::integer;
ALTER TABLE "Service" ALTER COLUMN "supplyCost" TYPE integer USING "supplyCost"::integer;
ALTER TABLE "Appointment" ALTER COLUMN "price" TYPE integer USING "price"::integer;
ALTER TABLE "Appointment" ALTER COLUMN "commissionAmount" TYPE integer USING "commissionAmount"::integer;
ALTER TABLE "Appointment" ALTER COLUMN "commissionRate" TYPE integer USING "commissionRate"::integer;
ALTER TABLE "Appointment" ALTER COLUMN "supplyCost" TYPE integer USING "supplyCost"::integer;
ALTER TABLE "Appointment" ALTER COLUMN "aestheticAmount" TYPE integer USING "aestheticAmount"::integer;
ALTER TABLE "CashSession" ALTER COLUMN "initialBase" TYPE integer USING "initialBase"::integer;
ALTER TABLE "CashSession" ALTER COLUMN "expectedCash" TYPE integer USING "expectedCash"::integer;
ALTER TABLE "CashSession" ALTER COLUMN "actualCash" TYPE integer USING "actualCash"::integer;
ALTER TABLE "CashSession" ALTER COLUMN "difference" TYPE integer USING "difference"::integer;
ALTER TABLE "Transaction" ALTER COLUMN "amount" TYPE integer USING "amount"::integer;
ALTER TABLE "PayrollRecord" ALTER COLUMN "grossRevenue" TYPE integer USING "grossRevenue"::integer;
ALTER TABLE "PayrollRecord" ALTER COLUMN "advancesDeducted" TYPE integer USING "advancesDeducted"::integer;
ALTER TABLE "PayrollRecord" ALTER COLUMN "netCommissionTotal" TYPE integer USING "netCommissionTotal"::integer;
ALTER TABLE "Product" ALTER COLUMN "price" TYPE integer USING "price"::integer;
ALTER TABLE "Product" ALTER COLUMN "salePrice" TYPE integer USING "salePrice"::integer;
