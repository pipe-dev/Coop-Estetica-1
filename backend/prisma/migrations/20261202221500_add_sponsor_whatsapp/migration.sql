-- AlterTable: Add independent WhatsApp number for Sponsor (/patrocinador) managed exclusively by OWNER
ALTER TABLE "BusinessConfig"
ADD COLUMN IF NOT EXISTS "sponsorWhatsapp" TEXT DEFAULT '';
