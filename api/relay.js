import { endpoint, Invalid } from '../lib/http.mjs';
import { relay } from '../lib/sponsor.mjs';

export const POST = endpoint(async (_, request) => {
  const text = await request.text();
  if (text.length > 60000) throw new Invalid('Payload too large');
  let body;
  try {
    body = JSON.parse(text);
    if (!body || typeof body !== 'object') throw new Error();
  } catch {
    throw new Invalid('Expected JSON');
  }
  return relay(body);
}, 'Stellar did not accept this transaction. Refresh, review it again and retry.');
