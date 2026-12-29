import { balance, u64, view } from '../scripts/stellar.mjs';
import { account, endpoint, Invalid } from '../lib/http.mjs';
import { fundingLink } from '../public/funding-link.js';
import { marketById } from '../lib/markets.mjs';
import { healthReading } from '../lib/risk.mjs';

async function read(index, market) {
  const address = await view(market.factory, 'policy_at', u64(index));
  if (!address) return { index, unavailable: true };
  const state = await view(address, 'get');
  return policyRow(index, market, address, state);
}

async function policyRow(index, market, address, state) {
  const checkHealth = state.status[0] === 'Active' && state.terms.trigger_price < 0n;
  const [[premium, collateral], locked, risk] = await Promise.all([
    view(address, 'payment_refs'), balance(address, market.debt), checkHealth ? healthReading(address) : null,
  ]);
  return { index, address, state, riskStatus: risk?.code, references: { premium, collateral }, locked, marketId: market.id, market,
    fundingUrl: fundingLink(index, address, market.id) };
}

// Every vault where the account is borrower or provider, newest first.
async function owned(owner, count, market) {
  const policies = [];
  let scanned = 0n;
  for (let high = count; high > 0n && scanned < 300n; high -= 25n) {
    const indices = [];
    for (let i = high; i > 0n && indices.length < 25; i--) indices.push(i);
    scanned += BigInt(indices.length);
    const rows = await Promise.all(indices.map(async index => {
      const address = await view(market.factory, 'policy_at', u64(index));
      if (!address) return { index, unavailable: true };
      const state = await view(address, 'get');
      return state.terms.borrower === owner || state.provider === owner ? policyRow(index, market, address, state) : null;
    }));
    policies.push(...rows.filter(Boolean));
  }
  return { factory: market.factory, marketId: market.id, count, policies, next: null, complete: scanned >= count };
}

export const GET = endpoint(async params => {
  const market = marketById(params.get('market'));
  if (!market || !market.factory) throw new Invalid('Unknown market');
  const before = params.get('before');
  const owner = params.get('account');
  if (owner !== null) return owned(account(owner), await view(market.factory, 'policy_count'), market);
  if (before !== null && !/^[1-9]\d{0,19}$/.test(before)) throw new Invalid('Invalid cursor');
  const count = await view(market.factory, 'policy_count');
  const cursor = before === null ? count + 1n : BigInt(before);
  if (cursor > count + 1n) throw new Invalid('Invalid cursor');
  const indices = [];
  for (let i = cursor - 1n; i > 0n && indices.length < 5; i--) indices.push(i);
  const policies = await Promise.all(indices.map(index => read(index, market)));
  return { factory: market.factory, marketId: market.id, count, policies,
    next: indices.at(-1) > 1n ? indices.at(-1) : null };
});
