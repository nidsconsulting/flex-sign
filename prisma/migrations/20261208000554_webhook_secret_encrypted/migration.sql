-- AlterTable
ALTER TABLE "webhook_delivery" ADD COLUMN     "last_error" TEXT;

-- AlterTable
ALTER TABLE "webhook_endpoint" ADD COLUMN     "secret_encrypted" TEXT;
