ALTER TABLE "Assignment" DROP CONSTRAINT "Assignment_enquiryId_fkey";
ALTER TABLE "Enquiry" DROP CONSTRAINT "Enquiry_pkey";
DROP INDEX "Enquiry_mobile_serviceId_key";
CREATE UNIQUE INDEX "Enquiry_id_key" ON "Enquiry"("id");
ALTER TABLE "Enquiry" ADD CONSTRAINT "Enquiry_pkey" PRIMARY KEY ("mobile", "serviceId");
ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_enquiryId_fkey"
  FOREIGN KEY ("enquiryId") REFERENCES "Enquiry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
