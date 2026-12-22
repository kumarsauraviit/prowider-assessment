import { Client } from 'pg';
import { Server } from 'socket.io';
import type { Server as HttpServer } from 'node:http';
import { db } from './db.js';
import type { Prisma } from '@prisma/client';
import { verifyRealtimeToken } from './services/auth.js';

type Event = { type: 'allocated'; enquiryId: string; providerIds: number[] } | { type: 'pending'; enquiryId: string }
  | { type: 'provider-updated'; providerId: number };

// PostgreSQL delivers NOTIFY messages only after the surrounding transaction commits.
export async function publish(tx: Prisma.TransactionClient, event: Event) {
  await tx.$queryRaw`SELECT pg_notify('prowider_dashboard', ${JSON.stringify(event)})::text AS result`;
}

export function attachRealtime(server: HttpServer) {
  const io = new Server(server, { transports: ['websocket'] });
  io.use(async (socket, next) => {
    try {
      const verified = verifyRealtimeToken(socket.handshake.auth?.token);
      if (!verified) {
        next(new Error('unauthorized'));
        return;
      }
      const user = await db.user.findUnique({
        where: { id: verified.userId },
        select: { id: true },
      });
      if (!user) {
        next(new Error('unauthorized'));
        return;
      }
      socket.data.userId = user.id;
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });
  io.on('connection', socket => {
    socket.on('join-provider-room', async (value: unknown, ack?: (result: unknown) => void) => {
      try {
        const id = Number(value);
        if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647 || !await db.provider.findUnique({ where: { id }, select: { id: true } })) {
          if (typeof ack === 'function') ack({ ok: false });
          return;
        }
        await socket.join('provider_' + id);
        if (typeof ack === 'function') ack({ ok: true });
      } catch { if (typeof ack === 'function') ack({ ok: false }); }
    });
    socket.on('join-admin-dashboard', () => { void socket.join('admin-dashboard'); });
  });
  let stopped = false;
  let listener: Client | undefined;
  let timer: NodeJS.Timeout | undefined;
  const reconnect = () => {
    if (stopped || timer) return;
    timer = setTimeout(() => { timer = undefined; void connect(); }, 5000);
    timer.unref();
  };
  async function connect() {
    if (stopped) return;
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    listener = client;
    client.on('error', () => { console.error('Dashboard database listener disconnected'); reconnect(); });
    client.on('end', reconnect);
    client.on('notification', msg => {
      if (msg.channel !== 'prowider_dashboard' || !msg.payload) return;
      try {
        const event = JSON.parse(msg.payload) as Event;
        if (event.type === 'allocated' && Array.isArray(event.providerIds)) {
          for (const providerId of event.providerIds) {
            io.to('provider_' + providerId).emit('new-lead-assigned', {
              enquiryId: event.enquiryId, providerId, message: 'A new lead has been assigned',
            });
          }
          io.to('admin-dashboard').emit('enquiry-updated', { enquiryId: event.enquiryId, status: 'Registered' });
        } else if (event.type === 'pending') {
          io.to('admin-dashboard').emit('enquiry-updated', { enquiryId: event.enquiryId, status: 'Pending' });
        } else if (event.type === 'provider-updated') {
          io.to('provider_' + event.providerId).emit('provider-updated', { providerId: event.providerId });
          io.to('admin-dashboard').emit('provider-updated', { providerId: event.providerId });
        }
      } catch { console.error('Invalid dashboard event'); }
    });
    try { await client.connect(); await client.query('LISTEN prowider_dashboard'); }
    catch { console.error('Dashboard database listener unavailable'); void client.end().catch(() => {}); reconnect(); }
  }
  void connect();
  server.on('close', () => { stopped = true; if (timer) clearTimeout(timer); if (listener) void listener.end().catch(() => {}); io.close(); });
  return io;
}
