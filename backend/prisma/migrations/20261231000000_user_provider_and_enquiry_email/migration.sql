-- Link registered users to providers for provider lead emails, link enquiries to
-- their submitting user, and store enquiry-email details in EmailLog.payload.

-- AlterTable
ALTER TABLE "User" ADD COLUMN "providerId" INTEGER;

-- AlterTable
ALTER TABLE "Enquiry" ADD COLUMN "userId" TEXT;

-- AlterTable
ALTER TABLE "EmailLog" ADD COLUMN "payload" JSONB;

-- CreateIndex
CREATE UNIQUE INDEX "User_providerId_key" ON "User"("providerId");

-- CreateIndex
CREATE INDEX "Enquiry_userId_idx" ON "Enquiry"("userId");

-- AddForeignKey
ALTER TABLE "Enquiry" ADD CONSTRAINT "Enquiry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
