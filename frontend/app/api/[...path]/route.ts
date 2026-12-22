import { NextResponse, type NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

const BACKEND_URL = () => process.env.BACKEND_URL ?? 'http://127.0.0.1:5000';
const FORWARDED_HEADERS = ['content-type', 'accept', 'x-test-tools-key', 'cookie'];

async function proxy(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await context.params;
  const target = `${BACKEND_URL()}/api/${path.map(encodeURIComponent).join('/')}${request.nextUrl.search}`;
  const headers = new Headers();
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  const init: RequestInit = { method: request.method, headers, cache: 'no-store' };
  if (!['GET', 'HEAD'].includes(request.method)) {
    init.body = await request.arrayBuffer();
  }

  try {
    const upstream = await fetch(target, init);
    const responseHeaders = new Headers();
    responseHeaders.set('content-type', upstream.headers.get('content-type') ?? 'application/json');
    responseHeaders.set('cache-control', 'no-store');
    const headerBag = upstream.headers as Headers & { getSetCookie?: () => string[] };
    const setCookies = headerBag.getSetCookie
      ? headerBag.getSetCookie()
      : (upstream.headers.get('set-cookie') ? [upstream.headers.get('set-cookie') as string] : []);
    for (const cookie of setCookies) {
      responseHeaders.append('set-cookie', cookie);
    }
    return new NextResponse(await upstream.arrayBuffer(), {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch {
    return Response.json({ error: 'Backend service is unavailable.' }, { status: 503 });
  }
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE };
