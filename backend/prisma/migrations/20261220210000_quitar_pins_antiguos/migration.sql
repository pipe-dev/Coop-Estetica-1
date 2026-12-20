-- Los PIN dejaron de guardarse en texto: solo existen como hash (columnas *Hash).
-- Se quitan las columnas viejas, que aun contenian los PIN de fabrica en claro.
ALTER TABLE "BusinessConfig"
  DROP COLUMN IF EXISTS "masterPin",
  DROP COLUMN IF EXISTS "servicesAdminPin",
  DROP COLUMN IF EXISTS "productsAdminPin",
  DROP COLUMN IF EXISTS "adminPin",
  DROP COLUMN IF EXISTS "adminPinHash",
  DROP COLUMN IF EXISTS "specialistPin",
  DROP COLUMN IF EXISTS "telemetryPin";

-- El PIN personal ahora vive en "User"; el de cada TeamMember ya no se usa.
ALTER TABLE "TeamMember" DROP COLUMN IF EXISTS "pinHash";
