-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "Role" ADD VALUE 'ADMIN_SERVICIOS';
ALTER TYPE "Role" ADD VALUE 'ADMIN_PRODUCTOS';

-- DropForeignKey
ALTER TABLE "Appointment" DROP CONSTRAINT "Appointment_serviceId_fkey";

-- AlterTable
ALTER TABLE "Appointment" ADD COLUMN     "aestheticAmount" DOUBLE PRECISION,
ADD COLUMN     "commissionRate" DOUBLE PRECISION,
ADD COLUMN     "duration" INTEGER DEFAULT 60,
ADD COLUMN     "isBlocked" BOOLEAN DEFAULT false,
ADD COLUMN     "paymentMethod" TEXT DEFAULT 'Efectivo',
ADD COLUMN     "supplyCost" DOUBLE PRECISION DEFAULT 0,
ALTER COLUMN "serviceId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "BusinessConfig" ADD COLUMN     "productsAdminPin" TEXT DEFAULT '222222',
ADD COLUMN     "servicesAdminPin" TEXT DEFAULT '111111',
ALTER COLUMN "adminPin" SET DEFAULT '111111';

-- AlterTable
ALTER TABLE "Service" ADD COLUMN     "supplyCost" DOUBLE PRECISION DEFAULT 0;

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "serviceCategoryId" TEXT,
ADD COLUMN     "serviceCategoryName" TEXT,
ADD COLUMN     "specialistId" TEXT,
ADD COLUMN     "specialistName" TEXT;

-- CreateTable
CREATE TABLE "Announcement" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "image" TEXT,
    "linkUrl" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "date" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Announcement_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE SET NULL ON UPDATE CASCADE;

