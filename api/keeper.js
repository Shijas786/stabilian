import { handleCallback, send } from '@vercel/queue';
import { continuation, runKeeper } from '../lib/keeper.mjs';

const waiting = new Error('Vault still open');
export const POST = handleCallback(async (message, meta) => {
  if (await runKeeper(message)) return;
  // Rotate before the queue forces long retry delays. Never reset the
  // original deadline or acknowledge the old message before enqueueing.
  const next = continuation(message, meta);
  if (!next) throw waiting;
  await send('settlements', next.message, next.options);
}, {
  retry: error => ({ afterSeconds: error === waiting ? 30 : 60 }),
});
