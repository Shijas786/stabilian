import { StrKey } from '@stellar/stellar-sdk';
import { endpoint, Invalid } from '../lib/http.mjs';
import { status } from '../lib/monitor.mjs';
import { botName } from '../lib/telegram.mjs';

export const GET = endpoint(async params => {
  const vault = params.get('vault');
  if (!StrKey.isValidContract(vault)) throw new Invalid('Expected a vault address');
  return { vault, report: await status(vault), bot: botName(), now: Math.floor(Date.now() / 1000) };
});
