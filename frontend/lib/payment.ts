import { api } from './api';
import type { VerifyPaymentResponse } from './types';

export type PaymentStatusKind = 'info' | 'success' | 'error';

type RazorpayResponse = {
  razorpay_order_id?: string;
  razorpay_payment_id?: string;
  razorpay_signature?: string;
};

type RazorpayFailure = {
  error?: {
    metadata?: { order_id?: string; payment_id?: string };
    description?: string;
  };
};

type RazorpayInstance = {
  open: () => void;
  on: (event: string, handler: (response: RazorpayFailure) => void) => void;
};

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayInstance;
  }
}

type OrderResponse = {
  paymentId: string;
  orderId: string;
  keyId: string;
  amount: number;
  currency: string;
  status: string;
};

let checkoutScript: Promise<void> | null = null;

function loadCheckout(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  if (!checkoutScript) {
    checkoutScript = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.onload = () => resolve();
      script.onerror = () => {
        checkoutScript = null;
        script.remove();
        reject(new Error('Unable to load Razorpay Checkout.'));
      };
      document.head.append(script);
    });
  }
  return checkoutScript;
}

async function confirmPayment(
  providerId: number,
  order: OrderResponse,
  response: RazorpayResponse,
  onStatus: (text: string, kind: PaymentStatusKind) => void,
): Promise<VerifyPaymentResponse | null> {
  const orderId = response.razorpay_order_id;
  const paymentId = response.razorpay_payment_id;
  const signature = response.razorpay_signature;

  if (!orderId || !paymentId || !signature) {
    onStatus('Payment response was incomplete. No subscription was activated.', 'error');
    return null;
  }
  if (orderId !== order.orderId) {
    onStatus('Payment order mismatch. No subscription was activated.', 'error');
    return null;
  }

  onStatus('Payment received. Verifying payment with the server...', 'info');
  try {
    const result = await api<VerifyPaymentResponse>('/api/payment/verify', {
      method: 'POST',
      body: JSON.stringify({
        providerId: `provider_${providerId}`,
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: signature,
      }),
    });
    if (result.status !== 'SUCCESS' || result.subscriptionStatus !== 'ACTIVE') {
      throw new Error('Payment was verified but the subscription is not active. Please contact support.');
    }
    onStatus(
      `Payment successful. Payment ID: ${result.razorpayPaymentId}. ` +
        `Subscription: ${result.subscriptionStatus}. ` +
        `Monthly quota: ${result.used}/${result.monthlyLimit} used (${result.remaining} remaining).` +
        (result.alreadyProcessed ? ' This payment was already processed.' : ''),
      'success',
    );
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    onStatus(`Payment verification failed: ${message}. No subscription was activated.`, 'error');
    return null;
  }
}

/**
 * Razorpay Standard Checkout flow:
 * create order on the server -> open Checkout -> verify the signed response on the server.
 * The amount always comes from the server-side order; the browser never chooses it.
 */
export async function startSubscriptionCheckout(
  providerId: number,
  onStatus: (text: string, kind: PaymentStatusKind) => void,
): Promise<VerifyPaymentResponse | null> {
  onStatus('Preparing secure checkout...', 'info');
  try {
    await loadCheckout();
    const order = await api<OrderResponse>('/api/payment/create-order', {
      method: 'POST',
      body: JSON.stringify({ providerId }),
    });
    if (!order.keyId || !order.orderId || !order.paymentId) {
      throw new Error('Payment order response is incomplete.');
    }

    return await new Promise<VerifyPaymentResponse | null>((resolve) => {
      let finished = false;
      let verifying = false;
      let failed = false;
      const finish = (value: VerifyPaymentResponse | null = null) => {
        if (!finished) {
          finished = true;
          resolve(value);
        }
      };

      const Razorpay = window.Razorpay;
      if (!Razorpay) {
        onStatus('Unable to load Razorpay Checkout.', 'error');
        finish();
        return;
      }

      const checkout = new Razorpay({
        key: order.keyId,
        order_id: order.orderId,
        amount: order.amount,
        currency: order.currency,
        name: 'Prowider',
        description: 'Provider subscription',
        handler: (response: RazorpayResponse) => {
          verifying = true;
          void confirmPayment(providerId, order, response, onStatus).then((result) => finish(result));
        },
        modal: {
          dismiss_on_escape: true,
          ondismiss: () => {
            if (verifying) return;
            if (!finished && !failed) {
              onStatus('Checkout cancelled. No payment was taken.', 'info');
            }
            finish();
          },
        },
      });
      checkout.on('payment.failed', (response: RazorpayFailure) => {
        failed = true;
        const description = response?.error?.description;
        onStatus(
          description
            ? `Payment failed (${description}). Your subscription was not activated.`
            : 'Payment failed. Your subscription was not activated.',
          'error',
        );
      });
      onStatus('Opening Razorpay Checkout...', 'info');
      checkout.open();
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to start checkout. Please try again.';
    onStatus(message, 'error');
    return null;
  }
}
