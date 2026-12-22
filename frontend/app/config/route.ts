export const dynamic = 'force-dynamic';

export async function GET() {
  const socketUrl =
    process.env.SOCKET_URL ??
    process.env.NEXT_PUBLIC_SOCKET_URL ??
    'http://127.0.0.1:5000';
  return Response.json({ socketUrl });
}
