export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

type ApiOptions = RequestInit & { testKey?: string };

export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const { testKey, ...init } = options;
  const headers = new Headers(init.headers);
  if (testKey) headers.set('x-test-tools-key', testKey);
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers, cache: 'no-store' });
  } catch {
    throw new ApiError('Unable to reach the server. Check that the backend is running.', 0);
  }
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }
  if (!response.ok) {
    const payload = (data ?? {}) as { error?: unknown; code?: unknown };
    const message =
      typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`;
    if (
      response.status === 401 &&
      typeof window !== 'undefined' &&
      !path.startsWith('/api/auth/') &&
      /authentication required|not authenticated/i.test(message) &&
      window.location.pathname !== '/login' &&
      window.location.pathname !== '/register'
    ) {
      window.location.assign('/login');
    }
    throw new ApiError(
      message,
      response.status,
      typeof payload.code === 'string' ? payload.code : undefined,
    );
  }
  return data as T;
}

export function statusBadgeClass(status: string | null | undefined): string {
  if (status === 'SENT' || status === 'SUCCESS' || status === 'ACTIVE') return 'badge good';
  if (status === 'FAILED') return 'badge bad';
  if (status === 'PENDING' || status === 'QUEUED') return 'badge pending';
  return 'badge neutral';
}

export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
