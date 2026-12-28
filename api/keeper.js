import { handleCallback, send } from '@vercel/queue';
import { continuation, runKeeper } from '../lib/keeper.mjs';
import { record } from '../lib/monitor.mjs';
import { notify } from '../lib/telegram.mjs';

const waiting = new Error('Vault still open');
export const POST = handleCallback(async (message, meta) => {
  const at = Math.floor(Date.now() / 1000);
  const result = await runKeeper(message).catch(() => ({ code: 'unavailable' }));
  // Storage and notification errors must not prevent the next repayment attempt.
  try {
    const change = await record(message, result, at);
    await notify(message.vault, change);
  } catch (error) {
    if (result.closed) throw error;
  }
  if (result.closed) return;
  // Rotate before the queue forces long retry delays. Never reset the
  // original deadline or acknowledge the old message before enqueueing.
  const next = continuation(message, meta);
  if (!next) {
    if (result.code === 'unavailable' || result.code === 'failed') throw Error('Retry policy');
    throw waiting;
  }
  await send('settlements', next.message, next.options);
}, {
  retry: error => ({ afterSeconds: error === waiting ? 30 : 60 }),
});
