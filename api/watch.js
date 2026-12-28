import { send } from '@vercel/queue';
import { StrKey } from '@stellar/stellar-sdk';
import { endpoint, Invalid } from '../lib/http.mjs';
import { enrollment, watchKey } from '../lib/keeper.mjs';

export const POST = endpoint(async (_, request) => {
  const text = await request.text();
  let body;
  try {
    if (text.length > 16000) throw new Error();
    body = JSON.parse(text);
    if (!StrKey.isValidContract(body.vault) || typeof body.approval !== 'string') throw new Error();
  } catch {
    throw new Invalid('Expected vault and signed approval');
  }
  const { message, remaining } = await enrollment(body);
  const { messageId } = await send('settlements', message, {
    idempotencyKey: watchKey(message), retentionSeconds: remaining + 600,
  });
  return { messageId, vault: message.vault, expiration: message.expiration };
});
