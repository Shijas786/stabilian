import { handleCallback } from '@vercel/queue';
import { runKeeper } from '../lib/keeper.mjs';

const waiting = new Error('Vault still open');
export const POST = handleCallback(async message => {
  if (!await runKeeper(message)) throw waiting;
}, {
  retry: error => ({ afterSeconds: error === waiting ? 30 : 60 }),
});
