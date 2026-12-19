-- PIN personal por usuario (especialista)
-- Agrega columna pinHash (Bcrypt) a TeamMember para que cada persona tenga su propio PIN de acceso

-- AlterTable
ALTER TABLE "TeamMember" ADD COLUMN IF NOT EXISTS "pinHash" TEXT;
