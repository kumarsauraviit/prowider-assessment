ALTER TABLE "Enquiry" ALTER COLUMN status SET DEFAULT 'Pending';
UPDATE "Enquiry" SET status = 'Pending' WHERE status = 'PENDING_ALLOCATION';
UPDATE "Enquiry" SET status = 'Registered' WHERE status = 'ALLOCATED';
