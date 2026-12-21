-- Horario de reservas configurable, horario y ausencias por especialista, y candado de la base contra citas cruzadas.

ALTER TABLE "BusinessConfig"
  ADD COLUMN "openMinute" INTEGER NOT NULL DEFAULT 480,
  ADD COLUMN "closeMinute" INTEGER NOT NULL DEFAULT 1140,
  ADD COLUMN "slotStep" INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN "minNoticeMinutes" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "maxAdvanceDays" INTEGER NOT NULL DEFAULT 120;

ALTER TABLE "TeamMember"
  ADD COLUMN "workDays" INTEGER[] NOT NULL DEFAULT ARRAY[0, 1, 2, 3, 4, 5, 6],
  ADD COLUMN "workStart" INTEGER,
  ADD COLUMN "workEnd" INTEGER;

CREATE TABLE "TimeOff" (
  "id" TEXT NOT NULL,
  "specialistId" TEXT NOT NULL,
  "startDate" TEXT NOT NULL,
  "endDate" TEXT NOT NULL,
  "reason" TEXT NOT NULL DEFAULT 'Vacaciones',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TimeOff_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "TimeOff_specialistId_startDate_endDate_idx" ON "TimeOff"("specialistId", "startDate", "endDate");
ALTER TABLE "TimeOff" ADD CONSTRAINT "TimeOff_specialistId_fkey"
  FOREIGN KEY ("specialistId") REFERENCES "TeamMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- "9:30 AM", "1:00 PM - 2:30 PM" o "14:00" -> minutos desde la medianoche (solo mira la hora de inicio).
CREATE OR REPLACE FUNCTION cita_minutos(t text) RETURNS integer
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  m text[];
  h integer;
BEGIN
  m := regexp_match(t, '^\s*(\d{1,2}):(\d{2})\s*([AaPp][Mm])?');
  IF m IS NULL THEN RETURN NULL; END IF;
  h := m[1]::integer;
  IF m[3] IS NOT NULL THEN
    IF upper(m[3]) = 'PM' AND h < 12 THEN h := h + 12; END IF;
    IF upper(m[3]) = 'AM' AND h = 12 THEN h := 0; END IF;
  END IF;
  RETURN h * 60 + m[2]::integer;
END $$;

-- Pase lo que pase en la aplicación, la base nunca guarda dos citas (o bloqueos) cruzados de la misma especialista.
CREATE OR REPLACE FUNCTION cita_sin_solape() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  s integer;
  e integer;
  clash text;
BEGIN
  IF NEW."deletedAt" IS NOT NULL OR NEW.status = 'Cancelada' THEN RETURN NEW; END IF;
  s := cita_minutos(NEW.time);
  IF s IS NULL THEN RETURN NEW; END IF;
  e := s + COALESCE(NULLIF(NEW.duration, 0), 60);

  PERFORM pg_advisory_xact_lock(hashtext('cita:' || NEW."specialistId" || ':' || NEW.date));

  SELECT a.time INTO clash
  FROM "Appointment" a
  WHERE a."specialistId" = NEW."specialistId"
    AND a.date = NEW.date
    AND a."deletedAt" IS NULL
    AND a.status <> 'Cancelada'
    AND a.id <> NEW.id
    AND cita_minutos(a.time) IS NOT NULL
    AND GREATEST(s, cita_minutos(a.time)) < LEAST(e, cita_minutos(a.time) + COALESCE(NULLIF(a.duration, 0), 60))
  LIMIT 1;

  IF clash IS NOT NULL THEN
    RAISE EXCEPTION 'CITA_SOLAPADA: la especialista ya tiene una cita o bloqueo a las %', clash;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS cita_sin_solape_trg ON "Appointment";
CREATE TRIGGER cita_sin_solape_trg
  BEFORE INSERT OR UPDATE OF "specialistId", date, time, duration, status, "deletedAt" ON "Appointment"
  FOR EACH ROW EXECUTE FUNCTION cita_sin_solape();
