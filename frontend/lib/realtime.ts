import { io } from 'socket.io-client';

type RealtimeOptions = {
  admin?: boolean;
  providerIds?: number[];
  onUpdate: () => void;
  onConnection?: (state: string) => void;
};

async function resolveSocketUrl(): Promise<string> {
  try {
    const response = await fetch('/config', { cache: 'no-store' });
    if (response.ok) {
      const config = (await response.json()) as { socketUrl?: string };
      if (config.socketUrl) return config.socketUrl;
    }
  } catch {
    // Fall through to the local default.
  }
  return process.env.NEXT_PUBLIC_SOCKET_URL ?? 'http://127.0.0.1:5000';
}

async function resolveRealtimeToken(): Promise<string> {
  const response = await fetch('/api/realtime-token', { cache: 'no-store' });
  if (response.status === 401) {
    if (typeof window !== 'undefined') window.location.assign('/login');
    throw new Error('Not authenticated');
  }
  if (!response.ok) throw new Error('Unable to authenticate realtime connection.');
  const data = (await response.json()) as { token?: string };
  if (!data.token) throw new Error('Realtime token missing.');
  return data.token;
}

export async function connectDashboard({
  admin = false,
  providerIds = [],
  onUpdate,
  onConnection,
}: RealtimeOptions): Promise<() => void> {
  const socketUrl = await resolveSocketUrl();
  const token = await resolveRealtimeToken();
  const socket = io(socketUrl, {
    transports: ['websocket'],
    autoConnect: false,
    auth: { token },
  });

  const join = () => {
    for (const id of providerIds) socket.emit('join-provider-room', id);
    if (admin) socket.emit('join-admin-dashboard');
  };

  socket.on('connect', () => {
    join();
    onConnection?.('Live');
    onUpdate();
  });
  socket.on('disconnect', () => onConnection?.('Disconnected'));
  socket.on('connect_error', () => onConnection?.('Reconnecting'));
  socket.io.on('reconnect_attempt', () => onConnection?.('Reconnecting'));
  socket.on('new-lead-assigned', onUpdate);
  socket.on('enquiry-updated', onUpdate);
  socket.on('provider-updated', onUpdate);

  const hide = () => socket.disconnect();
  const show = (event: PageTransitionEvent) => {
    if (event.persisted) socket.connect();
  };
  window.addEventListener('pagehide', hide);
  window.addEventListener('pageshow', show);
  socket.connect();

  return () => {
    window.removeEventListener('pagehide', hide);
    window.removeEventListener('pageshow', show);
    socket.removeAllListeners();
    socket.disconnect();
  };
}
