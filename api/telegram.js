import { authenticated, command } from '../lib/telegram.mjs';

export async function POST(request) {
  if (!authenticated(request)) return new Response(null, { status: 403 });
  await command(await request.json());
  return new Response(null, { status: 204 });
}
