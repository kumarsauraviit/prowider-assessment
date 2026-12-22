import crypto from "node:crypto";
import { createServer } from "node:http";
import { Prisma } from "@prisma/client";

import { db } from "./db.js";
import { dashboard } from "./services/dashboard.js";
import { allocate, transaction, monthKey } from "./services/allocation.js";
import { attachRealtime, publish } from "./realtime.js";
import { initiateSubscription } from "./services/subscriptions.js";
import { createTestOrder } from "./services/razorpay-orders.js";
import { verifyCheckoutPayment } from "./services/payment-verification.js";
import { retryPendingAllocations } from "./services/retry-pending.js";
import {
  listNotifications,
  processNotificationJobs,
  resetFailedNotifications,
} from "./services/notifications.js";
import {
  duplicateSimulatedPayment,
  listPayments,
  simulatePayment,
  type SimulationOutcome,
} from "./services/payment-simulation.js";
import {
  AuthError,
  clearSessionCookie,
  createRealtimeToken,
  createSession,
  deleteSessionFromRequest,
  getSessionUser,
  loginUser,
  registerUser,
  sessionCookie,
  type PublicUser,
} from "./services/auth.js";
import {
  enqueueEmailLog,
  listUserEmails,
  queueUserEmail,
} from "./services/email-queue.js";
import { smtpConfig } from "./services/email-config.js";

async function readJsonBody(
  req: import("node:http").IncomingMessage,
  limit: number,
): Promise<
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; status: number; error: string }
> {
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      const buffer = Buffer.from(chunk);
      size += buffer.length;
      if (size > limit) {
        return { ok: false, status: 413, error: "Request too large" };
      }
      chunks.push(buffer);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8") || "null");
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, status: 400, error: "Invalid JSON" };
    }
    return { ok: true, value: value as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON" };
  }
}

const PUBLIC_API_PATHS = new Set([
  "/api/auth/register",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/me",
]);

function parseProviderId(raw: unknown): number {
  return typeof raw === "number"
    ? raw
    : typeof raw === "string" && /^provider_\d+$/.test(raw)
      ? Number(raw.slice(9))
      : NaN;
}

// Test-tool routes can change quotas and subscriptions. They require a shared key header
// so ordinary visitors cannot trigger them from the public dashboard.
function authorizeTestTools(
  req: import("node:http").IncomingMessage,
  reply: (status: number, body: unknown) => void,
): boolean {
  const configured = process.env.TEST_TOOLS_KEY;
  if (!configured) {
    reply(503, {
      error: "Test tools are disabled. Set TEST_TOOLS_KEY on the server to enable them.",
    });
    return false;
  }
  const header = req.headers["x-test-tools-key"];
  const supplied = Array.isArray(header) ? header[0] : header;
  if (typeof supplied !== "string" || !supplied) {
    reply(401, { error: "A valid test tools key is required." });
    return false;
  }
  const a = crypto.createHash("sha256").update(supplied).digest();
  const b = crypto.createHash("sha256").update(configured).digest();
  if (!crypto.timingSafeEqual(a, b)) {
    reply(401, { error: "A valid test tools key is required." });
    return false;
  }
  return true;
}

async function handler(
  req: import("node:http").IncomingMessage,
  res: import("node:http").ServerResponse,
) {
  const reply = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  if (req.method === "GET" && req.url === "/health") {
    reply(200, { status: "ok" });
    return;
  }
  const url = new URL(req.url ?? "/", "http://127.0.0.1");

  // Basic authentication: email/password accounts with database-backed sessions.
  if (req.method === "POST" && url.pathname === "/api/auth/register") {
    const body = await readJsonBody(req, 4096);
    if (!body.ok) {
      reply(body.status, { error: body.error });
      return;
    }
    try {
      const user = await registerUser({
        name: body.value.name,
        email: body.value.email,
        password: body.value.password,
      });
      const session = await createSession(user.id);
      res.setHeader("Set-Cookie", sessionCookie(session.token));
      let emailQueued = false;
      try {
        const email = await queueUserEmail({
          userId: user.id,
          to: user.email,
          name: user.name,
          template: "welcome",
        });
        emailQueued = email.queued;
      } catch (error) {
        console.error(
          "Welcome email queue failed",
          error instanceof Error ? error.name : "unknown",
        );
      }
      reply(201, {
        user,
        message: "Account created.",
        emailQueued,
      });
    } catch (error) {
      if (error instanceof AuthError) {
        reply(error.status, { error: error.message, code: error.code });
        return;
      }
      console.error("Registration failed", error instanceof Error ? error.name : "unknown");
      reply(503, { error: "Unable to create account. Please try again." });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/auth/login") {
    const body = await readJsonBody(req, 4096);
    if (!body.ok) {
      reply(body.status, { error: body.error });
      return;
    }
    try {
      const user = await loginUser({
        email: body.value.email,
        password: body.value.password,
      });
      const session = await createSession(user.id);
      res.setHeader("Set-Cookie", sessionCookie(session.token));
      reply(200, { user });
    } catch (error) {
      if (error instanceof AuthError) {
        reply(error.status, { error: error.message, code: error.code });
        return;
      }
      console.error("Login failed", error instanceof Error ? error.name : "unknown");
      reply(503, { error: "Unable to sign in. Please try again." });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/auth/logout") {
    try {
      await deleteSessionFromRequest(req);
    } catch (error) {
      console.error("Logout failed", error instanceof Error ? error.name : "unknown");
    }
    res.setHeader("Set-Cookie", clearSessionCookie());
    reply(200, { ok: true });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/auth/me") {
    try {
      const user = await getSessionUser(req);
      if (!user) {
        reply(401, { error: "Not authenticated." });
        return;
      }
      reply(200, { user });
    } catch (error) {
      console.error("Session lookup failed", error instanceof Error ? error.name : "unknown");
      reply(503, { error: "Unable to load account." });
    }
    return;
  }

  // Every remaining API route requires a registered, signed-in user. The only
  // unauthenticated endpoints are health, register, login, logout and auth/me.
  let currentUser: PublicUser | null = null;
  if (
    url.pathname.startsWith("/api/") &&
    !PUBLIC_API_PATHS.has(url.pathname)
  ) {
    try {
      currentUser = await getSessionUser(req);
    } catch (error) {
      console.error("Authentication check failed", error instanceof Error ? error.name : "unknown");
      reply(503, { error: "Unable to verify your session. Please try again." });
      return;
    }
    if (!currentUser) {
      reply(401, {
        error: "Authentication required. Please sign in or create an account.",
      });
      return;
    }
  }

  if (req.method === "GET" && url.pathname === "/api/realtime-token" && currentUser) {
    const realtime = createRealtimeToken(currentUser.id);
    reply(200, {
      token: realtime.token,
      expiresAt: realtime.expiresAt.toISOString(),
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/account/emails") {
    try {
      const user = await getSessionUser(req);
      if (!user) {
        reply(401, { error: "Not authenticated." });
        return;
      }
      reply(200, { items: await listUserEmails(user.id) });
    } catch (error) {
      console.error("Account email history failed", error instanceof Error ? error.name : "unknown");
      reply(503, { error: "Unable to load email history." });
    }
    return;
  }

  const retryEmail = url.pathname.match(/^\/api\/account\/emails\/([A-Za-z0-9]+)\/retry$/);
  if (req.method === "POST" && retryEmail) {
    try {
      const user = await getSessionUser(req);
      if (!user) {
        reply(401, { error: "Not authenticated." });
        return;
      }
      const log = await db.emailLog.findFirst({
        where: { id: retryEmail[1], userId: user.id },
        select: { id: true, status: true },
      });
      if (!log) {
        reply(404, { error: "Email not found." });
        return;
      }
      if (log.status === "SENT") {
        reply(200, { queued: false, message: "This email was already delivered." });
        return;
      }
      if (!smtpConfig()) {
        reply(503, { error: "Email service is not configured on the server." });
        return;
      }
      await db.emailLog.update({
        where: { id: log.id },
        data: { status: "PENDING", attempts: 0, lastError: null, sentAt: null },
      });
      const queued = await enqueueEmailLog(log.id);
      reply(202, {
        queued,
        message: queued
          ? "Email requeued for background delivery."
          : "Email reset to pending. It will be queued when Redis is available.",
      });
    } catch (error) {
      console.error("Email retry queue failed", error instanceof Error ? error.name : "unknown");
      reply(503, { error: "Unable to retry email." });
    }
    return;
  }

  if (req.method === "PATCH" && url.pathname === "/api/account/provider") {
    try {
      const user = await getSessionUser(req);
      if (!user) {
        reply(401, { error: "Not authenticated." });
        return;
      }
      const body = await readJsonBody(req, 1024);
      if (!body.ok) {
        reply(body.status, { error: body.error });
        return;
      }
      const raw = body.value.providerId;
      let providerId: number | null;
      if (raw === null || raw === "" || raw === undefined) {
        providerId = null;
      } else {
        providerId = Number(raw);
        if (!Number.isSafeInteger(providerId) || providerId < 1 || providerId > 2147483647) {
          reply(400, { error: "providerId must be a provider number or null." });
          return;
        }
      }
      if (providerId !== null) {
        const provider = await db.provider.findUnique({
          where: { id: providerId },
          select: { id: true },
        });
        if (!provider) {
          reply(404, { error: "Provider not found." });
          return;
        }
      }
      const updated = await db.user.update({
        where: { id: user.id },
        data: { providerId },
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          providerId: true,
          createdAt: true,
        },
      });
      reply(200, {
        user: { ...updated, createdAt: updated.createdAt.toISOString() },
        message:
          providerId === null
            ? "Provider association removed."
            : `Linked to Provider ${providerId}. Provider lead emails will be sent to ${updated.email}.`,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        reply(409, { error: "This provider is already linked to another account." });
        return;
      }
      console.error("Provider association update failed", error instanceof Error ? error.name : "unknown");
      reply(503, { error: "Unable to update provider association." });
    }
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/account/test-email") {
    try {
      const user = await getSessionUser(req);
      if (!user) {
        reply(401, { error: "Not authenticated." });
        return;
      }
      if (!smtpConfig()) {
        reply(503, { error: "Email service is not configured on the server." });
        return;
      }
      const email = await queueUserEmail({
        userId: user.id,
        to: user.email,
        name: user.name,
        template: "test",
      });
      reply(202, {
        queued: email.queued,
        email: {
          id: email.log.id,
          to: email.log.to,
          subject: email.log.subject,
          template: email.log.template,
          status: email.log.status,
        },
        message: email.queued
          ? "Test email queued for background delivery."
          : "Email saved. It will be queued when Redis is available.",
      });
    } catch (error) {
      console.error("Test email queue failed", error instanceof Error ? error.name : "unknown");
      reply(503, { error: "Unable to queue test email." });
    }
    return;
  }

  const paymentStatus = url.pathname.match(/^\/api\/payment\/status\/([A-Za-z0-9]+)$/);
  if (req.method === "GET" && paymentStatus) {
    try {
      const payment = await db.payment.findUnique({
        where: { id: paymentStatus[1] },
        select: {
          status: true,
          amount: true,
          currency: true,
          razorpayPaymentId: true,
          provider: { select: { subscriptionStatus: true } },
        },
      });
      reply(payment ? 200 : 404, payment
        ? {
            status: payment.status,
            subscriptionStatus: payment.provider.subscriptionStatus,
            razorpayPaymentId: payment.razorpayPaymentId,
            amount: payment.amount,
            currency: payment.currency,
          }
        : { error: "Payment not found." });
    } catch { reply(503, { error: "Payment status unavailable." }); }
    return;
  }
  if (url.pathname.startsWith("/api/test-tools/")) {
    if (!authorizeTestTools(req, reply)) return;
  }

  if (req.method === "GET" && url.pathname === "/api/test-tools/payments") {
    try {
      reply(200, await listPayments());
    } catch {
      reply(503, { error: "Unable to load payment history." });
    }
    return;
  }

  if (
    req.method === "GET" &&
    url.pathname === "/api/test-tools/notifications"
  ) {
    try {
      reply(200, await listNotifications());
    } catch {
      reply(503, { error: "Unable to load notifications." });
    }
    return;
  }

  if (
    req.method === "POST" &&
    url.pathname === "/api/test-tools/notifications/retry"
  ) {
    try {
      const reset = await resetFailedNotifications();
      const outcome = await processNotificationJobs();
      reply(200, {
        reset,
        configured: outcome.configured,
        processed: outcome.processed,
        sent: outcome.sent,
        failed: outcome.failed,
        skipped: outcome.skipped,
        queued: outcome.queued,
        message: outcome.configured
          ? outcome.queued > 0
            ? `Requeued ${reset} failed notification(s); queued ${outcome.queued} for BullMQ email delivery.`
            : `Requeued ${reset} failed notification(s); processed ${outcome.processed} (${outcome.sent} sent, ${outcome.failed} failed).`
          : `Requeued ${reset} failed notification(s) for the notification worker. SMTP is not configured, so delivery will wait for the worker and SMTP credentials.`,
      });
    } catch {
      reply(503, { error: "Unable to retry failed notifications." });
    }
    return;
  }

  if (
    req.method === "POST" &&
    url.pathname === "/api/test-tools/payments/simulate"
  ) {
    const body = await readJsonBody(req, 4096);
    if (!body.ok) {
      reply(body.status, { error: body.error });
      return;
    }
    const providerId = parseProviderId(body.value.providerId);
    const outcome = body.value.outcome;
    if (
      !Number.isSafeInteger(providerId) ||
      providerId < 1 ||
      providerId > 2147483647 ||
      !["success", "failed", "invalid-signature"].includes(String(outcome))
    ) {
      reply(400, {
        error:
          "Provide providerId and outcome (success, failed or invalid-signature).",
      });
      return;
    }
    try {
      const result = await simulatePayment(
        providerId,
        outcome as SimulationOutcome,
      );
      reply(result.status, result.body);
    } catch (error) {
      console.error(
        "[test-tools] Payment simulation failed:",
        error instanceof Error ? error.message : "Unknown error",
      );
      reply(503, { error: "Unable to simulate payment." });
    }
    return;
  }

  if (
    req.method === "POST" &&
    url.pathname === "/api/test-tools/payments/duplicate"
  ) {
    const body = await readJsonBody(req, 4096);
    if (!body.ok) {
      reply(body.status, { error: body.error });
      return;
    }
    const providerId = parseProviderId(body.value.providerId);
    const paymentRecordId =
      typeof body.value.paymentId === "string" && body.value.paymentId.trim()
        ? body.value.paymentId.trim()
        : undefined;
    if (
      !Number.isSafeInteger(providerId) ||
      providerId < 1 ||
      providerId > 2147483647
    ) {
      reply(400, { error: "Provide a valid providerId." });
      return;
    }
    try {
      const result = await duplicateSimulatedPayment(providerId, paymentRecordId);
      reply(result.status, result.body);
    } catch (error) {
      console.error(
        "[test-tools] Duplicate payment simulation failed:",
        error instanceof Error ? error.message : "Unknown error",
      );
      reply(503, { error: "Unable to repeat the payment event." });
    }
    return;
  }

  if (
    req.method === "POST" &&
    url.pathname === "/api/test-tools/retry-pending"
  ) {
    try {
      reply(200, await retryPendingAllocations());
    } catch {
      reply(503, { error: "Unable to fetch pending enquiries." });
    }
    return;
  }
  const reset = url.pathname.match(
    /^\/api\/test-tools\/providers\/(\d+)\/reset-quota$/,
  );
  if (req.method === "POST" && reset) {
    const providerId = Number(reset[1]);
    if (
      !Number.isSafeInteger(providerId) ||
      providerId < 1 ||
      providerId > 2147483647
    ) {
      reply(400, { error: "Invalid provider ID." });
      return;
    }
    try {
      const result = await transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Provider" WHERE id = ${providerId} FOR UPDATE`;
        const provider = await tx.provider.findUnique({
          where: { id: providerId },
        });
        if (!provider) return null;
        const month = monthKey();
        await tx.monthlyQuota.upsert({
          where: { providerId_month: { providerId, month } },
          create: { providerId, month, used: 0 },
          update: { used: 0 },
        });
        await tx.provider.update({
          where: { id: providerId },
          data: {
            remainingQuota: provider.monthlyLimit,
            quotaMonth: month,
          },
        });
        await publish(tx, { type: "provider-updated", providerId });
        return {
          success: true,
          providerId,
          remainingQuota: provider.monthlyLimit,
        };
      });
      reply(result ? 200 : 404, result ?? { error: "Provider not found." });
    } catch {
      reply(503, { error: "Unable to reset quota." });
    }
    return;
  }


  if (req.method === "POST" && url.pathname === "/api/payment/verify") {
    const body = await readJsonBody(req, 4096);
    if (!body.ok) {
      reply(body.status, { error: body.error });
      return;
    }
    const input = body.value;
    const providerId = parseProviderId(input.providerId);
    const orderId =
      typeof input.razorpay_order_id === "string" ? input.razorpay_order_id.trim() : "";
    const paymentId =
      typeof input.razorpay_payment_id === "string" ? input.razorpay_payment_id.trim() : "";
    const signature =
      typeof input.razorpay_signature === "string" ? input.razorpay_signature.trim() : "";

    if (
      !Number.isSafeInteger(providerId) ||
      providerId < 1 ||
      providerId > 2147483647 ||
      !orderId ||
      !paymentId ||
      !signature
    ) {
      reply(400, {
        error:
          "Provide providerId, razorpay_order_id, razorpay_payment_id and razorpay_signature.",
      });
      return;
    }

    try {
      console.info("[payment] Verifying Razorpay payment", {
        providerId,
        orderId,
        paymentId,
      });
      const result = await verifyCheckoutPayment({
        providerId,
        orderId,
        paymentId,
        signature,
      });
      if (result.ok) {
        console.info("[payment] Verification succeeded", {
          paymentId: result.body.paymentId,
          razorpayPaymentId: result.body.razorpayPaymentId,
          alreadyProcessed: result.body.alreadyProcessed,
          subscriptionStatus: result.body.subscriptionStatus,
        });
        reply(result.status, result.body);
      } else {
        console.warn("[payment] Verification rejected", {
          providerId,
          orderId,
          code: result.code,
        });
        reply(result.status, { error: result.error, code: result.code });
      }
    } catch (error) {
      console.error(
        "[payment] Verification request failed:",
        error instanceof Error ? error.message : "Unknown error",
      );
      reply(503, { error: "Unable to verify payment. Please try again." });
    }
    return;
  }

  if (
    req.method === "POST" &&
    ["/api/subscribe", "/api/payment/create-order"].includes(url.pathname)
  ) {
    const body = await readJsonBody(req, 1024);
    if (!body.ok) {
      reply(body.status, { error: body.error });
      return;
    }
    const id = parseProviderId(body.value.providerId);
    if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) {
      reply(400, { error: "Invalid provider ID." });
      return;
    }
    try {
      if (url.pathname === "/api/payment/create-order") {
        const order = await createTestOrder(id);
        if ("error" in order) {
          reply(order.error === "PROVIDER_NOT_FOUND" ? 404 : 503, {
            error:
              order.error === "PROVIDER_NOT_FOUND"
                ? "Provider not found."
                : "Razorpay test credentials are not configured.",
          });
        } else reply(201, order);
        return;
      }
      const payment = await initiateSubscription(id);
      reply(payment ? 201 : 404, payment ?? { error: "Provider not found." });
    } catch {
      reply(503, {
        error: "Unable to create payment order. Please try again.",
      });
    }
    return;
  }
  if (
    req.method === "GET" &&
    (url.pathname === "/api/dashboard/stats" ||
      url.pathname.startsWith("/api/providers") ||
      url.pathname.startsWith("/api/enquiries"))
  ) {
    try {
      const result = await dashboard(url.pathname, url.searchParams);
      reply(
        result === null || result === undefined ? 404 : 200,
        result ?? { error: "Not found" },
      );
    } catch (e) {
      const invalid = e instanceof Error && e.message.startsWith("Invalid");
      reply(invalid ? 400 : 503, {
        error: invalid ? e.message : "Dashboard data unavailable.",
      });
    }
    return;
  }
  if (req.method !== "POST" || req.url !== "/api/enquiries") {
    reply(404, { error: "Not found" });
    return;
  }
  let body: Record<string, unknown>;
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      const buffer = Buffer.from(chunk);
      size += buffer.length;
      if (size > 32768) {
        reply(413, { error: "Request too large" });
        return;
      }
      chunks.push(buffer);
    }
    body = JSON.parse(Buffer.concat(chunks).toString());
    if (!body || typeof body !== "object") throw new Error();
  } catch {
    reply(400, { error: "Invalid JSON" });
    return;
  }
  const { customer, mobile, city, description, serviceId } = body;
  if (
    typeof customer !== "string" ||
    !customer.trim() ||
    customer.trim().length > 120 ||
    typeof mobile !== "string" ||
    typeof city !== "string" ||
    !city.trim() ||
    city.trim().length > 120 ||
    typeof description !== "string" ||
    !description.trim() ||
    description.trim().length > 4000 ||
    typeof serviceId !== "number" ||
    !Number.isInteger(serviceId)
  ) {
    reply(400, {
      error: "Provide customer, mobile, city, serviceId and description.",
    });
    return;
  }
  const normalized = mobile.replace(/[\s()-]/g, "");
  if (!/^\+?\d{10,15}$/.test(normalized)) {
    reply(400, { error: "Invalid mobile number." });
    return;
  }
  try {
    const service = await db.service.findUnique({ where: { id: serviceId } });
    if (!service) {
      reply(400, { error: "Unknown service." });
      return;
    }
    const result = await transaction(async (tx) => {
      const enquiry = await tx.enquiry.create({
        data: {
          customer: customer.trim(),
          mobile: normalized,
          city: city.trim(),
          description: description.trim(),
          serviceId,
          userId: currentUser?.id ?? null,
          status: "Pending",
        },
      });
      const result = await allocate(tx, enquiry.id);
      if (result.status === "Pending")
        await publish(tx, { type: "pending", enquiryId: result.id });
      return result;
    });
    // Kick the notification queue right after commit so provider lead emails do not
    // wait for the next 60-second poll. The polling loop remains the safety net.
    if (result.status === "Registered") {
      void processNotificationJobs().catch((error) => {
        console.error(
          "Notification dispatch failed",
          error instanceof Error ? error.name : "unknown",
        );
      });
    }
    // Send the enquiry confirmation to the registered email of the signed-in user.
    if (currentUser) {
      const submitter = currentUser;
      void (async () => {
        try {
          const assignments =
            result.status === "Registered"
              ? await db.assignment.findMany({
                  where: { enquiryId: result.id },
                  include: { provider: { select: { name: true } } },
                })
              : [];
          await queueUserEmail({
            userId: submitter.id,
            to: submitter.email,
            name: submitter.name,
            template: "enquiry-received",
            payload: {
              enquiryId: result.id,
              customer: customer.trim(),
              city: city.trim(),
              service: service.name,
              status: result.status,
              reason: result.reason ?? null,
              providers: assignments.map((a) => a.provider.name),
            },
          });
        } catch (error) {
          console.error(
            "Enquiry confirmation email failed",
            error instanceof Error ? error.name : "unknown",
          );
        }
      })();
    }
    reply(201, {
      id: result.id,
      status: result.status,
      reason: result.reason,
      message:
        result.status === "Registered"
          ? "Enquiry registered."
          : "Enquiry saved pending allocation.",
    });
  } catch (e) {
    if (
      e instanceof Prisma.PrismaClientKnownRequestError &&
      e.code === "P2002"
    ) {
      reply(409, {
        error: "This mobile number already requested this service.",
      });
      return;
    }
    console.error(
      "Enquiry processing failed",
      e instanceof Error ? e.name : "unknown",
    );
    reply(503, { error: "Unable to process enquiry. Please try again." });
  }
}
const server = createServer((req, res) => {
  void handler(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});
attachRealtime(server);
const host = process.env.HOST ?? "127.0.0.1";
server.listen(Number(process.env.PORT ?? 5000), host, () =>
  console.log(`Enquiry API listening on http://${host}:${process.env.PORT ?? 5000}`),
);
// Single-service hosts (for example Render's free web service) cannot run separate
// worker services. RUN_WORKERS=true runs the same loops inside the API process.
if (process.env.RUN_WORKERS === "true") {
  void import("./workers/loops.js").then(
    ({ startAllocationLoop, startNotificationLoop }) => {
      startAllocationLoop();
      startNotificationLoop();
      console.log("Background workers started in API process");
    },
  );
}
