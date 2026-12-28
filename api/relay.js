import { endpoint, Invalid } from '../lib/http.mjs';
import { validate } from '../lib/sponsor.mjs';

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
  const { func, auth } = body;
  await validate({ func, auth });
  if (!process.env.CHANNELS_API_KEY) throw new Error('Missing sponsorship configuration');
  const response = await fetch('https://channels.openzeppelin.com/testnet/', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.CHANNELS_API_KEY}` },
    body: JSON.stringify({ params: { func, auth } }),
  });
  const result = await response.json();
  if (!response.ok || !result.success || !result.data?.hash) throw new Error('Submission failed');
  const { transactionId, hash, status } = result.data;
  return { success: true, data: { transactionId, hash, status } };
});
