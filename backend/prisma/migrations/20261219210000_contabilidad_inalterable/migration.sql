-- CONTABILIDAD INALTERABLE, NÓMINA ENLAZADA Y PIN SOLO COMO HASH
--
-- Es compatible con la versión del backend que ya está publicada: solo agrega columnas y
-- protecciones. Las columnas viejas de PIN se borran en una migración posterior, cuando la
-- versión nueva esté en línea.

-- ====================================================
-- 1. COLUMNAS, ÍNDICES Y ENLACES
-- ====================================================

-- Cada persona puede tener su usuario con PIN, sin correo ni contraseña.
ALTER TABLE "User" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "User" ALTER COLUMN "passwordHash" DROP NOT NULL;
ALTER TABLE "User" ADD COLUMN "pinHash" TEXT;
ALTER TABLE "User" ADD COLUMN "pinLookup" TEXT;
ALTER TABLE "User" ADD COLUMN "lastLoginAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "User_pinLookup_key" ON "User"("pinLookup");

ALTER TABLE "Appointment" ADD COLUMN "paidAt" TIMESTAMP(3);
ALTER TABLE "Appointment" ADD COLUMN "payrollRecordId" TEXT;
ALTER TABLE "Appointment" ADD COLUMN "payrollReversalId" TEXT;

ALTER TABLE "Transaction" ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Transaction" ADD COLUMN "createdBy" TEXT;
ALTER TABLE "Transaction" ADD COLUMN "payrollRecordId" TEXT;
ALTER TABLE "Transaction" ADD COLUMN "productId" TEXT;
ALTER TABLE "Transaction" ADD COLUMN "quantity" INTEGER;

ALTER TABLE "PayrollRecord" ADD COLUMN "reversalsDeducted" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "PayrollRecord" ADD COLUMN "previousBalance" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "PayrollRecord" ADD COLUMN "carriedBalance" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "PayrollRecord" ADD COLUMN "voidedAt" TIMESTAMP(3);
ALTER TABLE "PayrollRecord" ADD COLUMN "voidedBy" TEXT;
ALTER TABLE "PayrollRecord" ADD COLUMN "voidReason" TEXT;

ALTER TABLE "CashSession" ADD COLUMN "differenceNote" TEXT;
ALTER TABLE "CashSession" ADD COLUMN "resolutionType" TEXT;
ALTER TABLE "CashSession" ADD COLUMN "resolutionReason" TEXT;
ALTER TABLE "CashSession" ADD COLUMN "reconciledBy" TEXT;
ALTER TABLE "CashSession" ADD COLUMN "reconciledAt" TIMESTAMP(3);

-- Lo que ya estuviera cobrado conserva su fecha de cobro.
UPDATE "Transaction" SET "createdAt" = "date";
UPDATE "Appointment" a SET "paidAt" = t."date"
  FROM "Transaction" t
  WHERE t."appointmentId" = a."id" AND t."type" = 'Ingreso' AND a."paidAt" IS NULL;
UPDATE "Appointment" SET "paidAt" = "updatedAt" WHERE "status" = 'Pagada' AND "paidAt" IS NULL;

CREATE INDEX "Appointment_paidAt_idx" ON "Appointment"("paidAt");
CREATE INDEX "Appointment_payrollRecordId_idx" ON "Appointment"("payrollRecordId");
CREATE INDEX "Appointment_payrollReversalId_idx" ON "Appointment"("payrollReversalId");
CREATE INDEX "Transaction_specialistId_category_idx" ON "Transaction"("specialistId", "category");
CREATE INDEX "Transaction_payrollRecordId_idx" ON "Transaction"("payrollRecordId");
CREATE INDEX "SecurityAuditLog_action_timestamp_idx" ON "SecurityAuditLog"("action", "timestamp");

ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_payrollRecordId_fkey"
  FOREIGN KEY ("payrollRecordId") REFERENCES "PayrollRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_payrollReversalId_fkey"
  FOREIGN KEY ("payrollReversalId") REFERENCES "PayrollRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_appointmentId_fkey"
  FOREIGN KEY ("appointmentId") REFERENCES "Appointment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_payrollRecordId_fkey"
  FOREIGN KEY ("payrollRecordId") REFERENCES "PayrollRecord"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- El signo lo da el tipo: nunca hay montos negativos ni tipos inventados.
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_monto_y_tipo_validos"
  CHECK ("amount" >= 0 AND "type" IN ('Ingreso', 'Egreso'));

-- Solo puede haber un turno de caja abierto.
CREATE UNIQUE INDEX "CashSession_un_solo_turno_abierto" ON "CashSession" ("status") WHERE "status" = 'Abierta';

-- ====================================================
-- 2. LO REGISTRADO NO SE BORRA NI SE ALTERA
--    Los errores se corrigen con un contra-asiento, nunca cambiando el registro original.
--    El texto tras "REGISTRO_PROTEGIDO:" es el que ve la persona en pantalla.
-- ====================================================

CREATE FUNCTION "proteger_borrado_masivo"() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'REGISTRO_PROTEGIDO: La tabla % es contable y no se puede vaciar.', TG_TABLE_NAME;
END $$;

-- Una cita o un anticipo solo cambia de nómina si la nómina que lo tenía fue anulada.
CREATE FUNCTION "enlace_nomina_valido"(anterior TEXT, nuevo TEXT) RETURNS boolean
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF anterior IS NULL OR anterior IS NOT DISTINCT FROM nuevo THEN
    RETURN TRUE;
  END IF;
  RETURN nuevo IS NULL
    AND EXISTS (SELECT 1 FROM "PayrollRecord" WHERE "id" = anterior AND "status" = 'Anulado');
END $$;

-- ---------- Movimientos de dinero ----------
CREATE FUNCTION "proteger_movimiento"() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'REGISTRO_PROTEGIDO: Un movimiento de dinero no se puede borrar. Anúlalo para que quede el contra-asiento.';
  END IF;
  IF (to_jsonb(NEW) - 'payrollRecordId') IS DISTINCT FROM (to_jsonb(OLD) - 'payrollRecordId')
     OR NOT enlace_nomina_valido(OLD."payrollRecordId", NEW."payrollRecordId") THEN
    RAISE EXCEPTION 'REGISTRO_PROTEGIDO: Un movimiento de dinero no se puede modificar. Anúlalo y regístralo de nuevo.';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "proteger_movimiento" BEFORE UPDATE OR DELETE ON "Transaction"
  FOR EACH ROW EXECUTE FUNCTION "proteger_movimiento"();
CREATE TRIGGER "proteger_borrado_masivo" BEFORE TRUNCATE ON "Transaction"
  FOR EACH STATEMENT EXECUTE FUNCTION "proteger_borrado_masivo"();

-- ---------- Citas cobradas ----------
CREATE FUNCTION "proteger_cita_cobrada"() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  -- Datos de contacto, enlaces de nómina y la propia anulación: lo único que puede cambiar.
  editables TEXT[] := ARRAY['clientId', 'clientName', 'clientPhone', 'clientEmail', 'status', 'cancelReason',
    'cancelDetails', 'canceledBy', 'canceledAt', 'payrollRecordId', 'payrollReversalId', 'updatedAt'];
  anulacion TEXT[] := ARRAY['cancelReason', 'cancelDetails', 'canceledBy', 'canceledAt'];
  campo TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."paidAt" IS NOT NULL THEN
      RAISE EXCEPTION 'REGISTRO_PROTEGIDO: Una cita cobrada no se puede borrar. Anúlala con el PIN Maestro.';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' OR OLD."paidAt" IS NULL THEN
    -- La fecha de cobro siempre queda registrada, aunque el programa no la envíe.
    IF NEW."status" = 'Pagada' AND NEW."paidAt" IS NULL THEN
      NEW."paidAt" := (now() AT TIME ZONE 'UTC');
    END IF;
    RETURN NEW;
  END IF;

  IF (to_jsonb(NEW) - editables) IS DISTINCT FROM (to_jsonb(OLD) - editables) THEN
    RAISE EXCEPTION 'REGISTRO_PROTEGIDO: Una cita cobrada no se puede modificar. Anúlala con el PIN Maestro y agenda una nueva.';
  END IF;
  IF NEW."status" IS DISTINCT FROM OLD."status" THEN
    IF NOT (OLD."status" = 'Pagada' AND NEW."status" = 'Cancelada') THEN
      RAISE EXCEPTION 'REGISTRO_PROTEGIDO: Una cita cobrada solo puede pasar a anulada.';
    END IF;
  ELSE
    FOREACH campo IN ARRAY anulacion LOOP
      IF (to_jsonb(NEW) -> campo) IS DISTINCT FROM (to_jsonb(OLD) -> campo) THEN
        RAISE EXCEPTION 'REGISTRO_PROTEGIDO: Los datos de la anulación no se pueden modificar.';
      END IF;
    END LOOP;
  END IF;
  IF NOT enlace_nomina_valido(OLD."payrollRecordId", NEW."payrollRecordId")
     OR NOT enlace_nomina_valido(OLD."payrollReversalId", NEW."payrollReversalId") THEN
    RAISE EXCEPTION 'REGISTRO_PROTEGIDO: Esta cita ya quedó en una nómina pagada.';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "proteger_cita_cobrada" BEFORE INSERT OR UPDATE OR DELETE ON "Appointment"
  FOR EACH ROW EXECUTE FUNCTION "proteger_cita_cobrada"();
CREATE TRIGGER "proteger_borrado_masivo" BEFORE TRUNCATE ON "Appointment"
  FOR EACH STATEMENT EXECUTE FUNCTION "proteger_borrado_masivo"();

-- ---------- Turnos de caja ----------
CREATE FUNCTION "proteger_turno_de_caja"() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  apertura TEXT[] := ARRAY['id', 'responsibleId', 'responsibleName', 'initialBase', 'openedAt', 'deletedAt'];
  revision TEXT[] := ARRAY['isReconciled', 'reconciliationStatus', 'reconciliationId', 'resolutionType',
    'resolutionReason', 'reconciledBy', 'reconciledAt'];
  campo TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'REGISTRO_PROTEGIDO: Un turno de caja no se puede borrar.';
  END IF;
  FOREACH campo IN ARRAY apertura LOOP
    IF (to_jsonb(NEW) -> campo) IS DISTINCT FROM (to_jsonb(OLD) -> campo) THEN
      RAISE EXCEPTION 'REGISTRO_PROTEGIDO: La apertura de un turno de caja no se puede modificar.';
    END IF;
  END LOOP;
  IF OLD."status" = 'Cerrada' THEN
    IF (to_jsonb(NEW) - revision - 'differenceNote') IS DISTINCT FROM (to_jsonb(OLD) - revision - 'differenceNote') THEN
      RAISE EXCEPTION 'REGISTRO_PROTEGIDO: Un turno de caja cerrado no se puede modificar.';
    END IF;
    IF OLD."differenceNote" IS NOT NULL AND NEW."differenceNote" IS DISTINCT FROM OLD."differenceNote" THEN
      RAISE EXCEPTION 'REGISTRO_PROTEGIDO: La explicación de la diferencia ya fue registrada.';
    END IF;
    IF OLD."isReconciled" THEN
      FOREACH campo IN ARRAY revision LOOP
        IF (to_jsonb(NEW) -> campo) IS DISTINCT FROM (to_jsonb(OLD) -> campo) THEN
          RAISE EXCEPTION 'REGISTRO_PROTEGIDO: Este turno de caja ya fue revisado.';
        END IF;
      END LOOP;
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "proteger_turno_de_caja" BEFORE UPDATE OR DELETE ON "CashSession"
  FOR EACH ROW EXECUTE FUNCTION "proteger_turno_de_caja"();
CREATE TRIGGER "proteger_borrado_masivo" BEFORE TRUNCATE ON "CashSession"
  FOR EACH STATEMENT EXECUTE FUNCTION "proteger_borrado_masivo"();

-- ---------- Nómina ----------
CREATE FUNCTION "proteger_nomina"() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  anulacion TEXT[] := ARRAY['status', 'voidedAt', 'voidedBy', 'voidReason'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'REGISTRO_PROTEGIDO: Una nómina no se puede borrar. Anúlala para que quede el contra-asiento.';
  END IF;
  IF (to_jsonb(NEW) - anulacion) IS DISTINCT FROM (to_jsonb(OLD) - anulacion)
     OR NOT (OLD."status" = 'Pagado' AND NEW."status" = 'Anulado') THEN
    RAISE EXCEPTION 'REGISTRO_PROTEGIDO: Una nómina pagada no se puede modificar, solo anular.';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER "proteger_nomina" BEFORE UPDATE OR DELETE ON "PayrollRecord"
  FOR EACH ROW EXECUTE FUNCTION "proteger_nomina"();
CREATE TRIGGER "proteger_borrado_masivo" BEFORE TRUNCATE ON "PayrollRecord"
  FOR EACH STATEMENT EXECUTE FUNCTION "proteger_borrado_masivo"();

-- ---------- Registro de auditoría ----------
CREATE FUNCTION "proteger_auditoria"() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'REGISTRO_PROTEGIDO: El registro de auditoría no se puede modificar ni borrar.';
END $$;

CREATE TRIGGER "proteger_auditoria" BEFORE UPDATE OR DELETE ON "SecurityAuditLog"
  FOR EACH ROW EXECUTE FUNCTION "proteger_auditoria"();
CREATE TRIGGER "proteger_borrado_masivo" BEFORE TRUNCATE ON "SecurityAuditLog"
  FOR EACH STATEMENT EXECUTE FUNCTION "proteger_borrado_masivo"();

-- ====================================================
-- 3. PIN: SOLO HASH
--    Los PIN de fábrica estaban escritos en el código (repositorio público), así que no se
--    conservan: quedan sin asignar hasta que la Propietaria ponga uno nuevo en Configuración.
-- ====================================================
DO $$
DECLARE
  esquema TEXT;
  campo TEXT;
BEGIN
  SELECT n.nspname INTO esquema FROM pg_extension e
    JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pgcrypto';
  IF esquema IS NULL THEN
    CREATE EXTENSION pgcrypto;
    SELECT n.nspname INTO esquema FROM pg_extension e
      JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pgcrypto';
  END IF;

  FOREACH campo IN ARRAY ARRAY['masterPin', 'servicesAdminPin', 'productsAdminPin', 'adminPin', 'specialistPin', 'telemetryPin'] LOOP
    EXECUTE format(
      'UPDATE "BusinessConfig" SET %1$I = %3$I.crypt(btrim(%2$I), %3$I.gen_salt(''bf'', 10))
         WHERE %1$I IS NULL AND btrim(%2$I) ~ ''^[0-9]{4,8}$''
           AND btrim(%2$I) NOT IN (''202626'', ''111111'', ''222222'', ''777777'', ''5214'', ''2026'')',
      campo || 'Hash', campo, esquema);
    EXECUTE format('UPDATE "BusinessConfig" SET %1$I = NULL WHERE %1$I IS NOT NULL', campo);
  END LOOP;
END $$;

-- "adminPin" y "servicesAdminPin" eran el mismo acceso guardado dos veces.
UPDATE "BusinessConfig" SET "servicesAdminPinHash" = "adminPinHash" WHERE "servicesAdminPinHash" IS NULL;

-- ====================================================
-- 4. SUPABASE: la tabla interna de migraciones quedaba legible desde su API pública.
-- ====================================================
DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    ALTER TABLE "_prisma_migrations" ENABLE ROW LEVEL SECURITY;
  END IF;
END $$;
