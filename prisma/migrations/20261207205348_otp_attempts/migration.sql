-- AlterTable
ALTER TABLE "recipient_session" ADD COLUMN     "otp_attempts" INTEGER NOT NULL DEFAULT 0;
