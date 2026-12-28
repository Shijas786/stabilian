import { account, endpoint, Invalid } from '../lib/http.mjs';
import { readPosition } from '../lib/risk.mjs';

export const GET = endpoint(params => {
  const address = account(params.get('address'));
  if (!['targetBps', 'dropBps', 'payout'].some(k => params.has(k))) return readPosition(address);
  function amount(name, fallback, low, high) {
    const raw = params.get(name) ?? fallback;
    if (!/^\d{1,19}$/.test(raw) || BigInt(raw) < low || BigInt(raw) > high) {
      throw new Invalid(`Invalid ${name}`);
    }
    return BigInt(raw);
  }
  return readPosition(address, {
    targetBps: amount('targetBps', '15000', 10000n, 100000n),
    dropBps: amount('dropBps', '0', 0n, 9999n),
    payout: amount('payout', '0', 0n, (1n << 63n) - 1n),
  });
});
