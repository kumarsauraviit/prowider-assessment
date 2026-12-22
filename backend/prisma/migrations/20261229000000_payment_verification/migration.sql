-- Store the verified Razorpay payment ID against the internal payment record.
ALTER TABLE "Payment" ADD COLUMN "razorpayPaymentId" TEXT;
CREATE UNIQUE INDEX "Payment_razorpayPaymentId_key" ON "Payment"("razorpayPaymentId");
