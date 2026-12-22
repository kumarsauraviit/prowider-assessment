ALTER TABLE "Payment" ADD COLUMN "razorpayOrderId" TEXT;
CREATE UNIQUE INDEX "Payment_razorpayOrderId_key" ON "Payment"("razorpayOrderId");
