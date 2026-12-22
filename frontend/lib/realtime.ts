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

export async function connectDashboard({
  admin = false,
  providerIds = [],
  onUpdate,
  onConnection,
}: RealtimeOptions): Promise<() => void> {
  const socketUrl = await resolveSocketUrl();
  const socket = io(socketUrl, { transports: ['websocket'], autoConnect: false });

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
