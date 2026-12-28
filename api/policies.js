import deployment from '../deployment.json' with { type: 'json' };
import { balance, u64, view } from '../scripts/stellar.mjs';
import { endpoint, Invalid } from '../lib/http.mjs';
import { fundingLink } from '../public/funding-link.js';

export const GET = endpoint(async params => {
  const factory = deployment.deployments.factory.address;
  const before = params.get('before');
  if (before !== null && !/^[1-9]\d{0,19}$/.test(before)) throw new Invalid('Invalid cursor');
  const count = await view(factory, 'policy_count');
  const cursor = before === null ? count + 1n : BigInt(before);
  if (cursor > count + 1n) throw new Invalid('Invalid cursor');
  const indices = [];
  for (let i = cursor - 1n; i > 0n && indices.length < 5; i--) indices.push(i);
  const policies = await Promise.all(indices.map(async index => {
    const address = await view(factory, 'policy_at', u64(index));
    if (!address) return { index, unavailable: true };
    const [state, [premium, collateral], locked] = await Promise.all([
      view(address, 'get'), view(address, 'payment_refs'), balance(address),
    ]);
    return { index, address, state, references: { premium, collateral }, locked,
      fundingUrl: fundingLink(index, address) };
  }));
  return { factory, count, policies, next: indices.at(-1) > 1n ? indices.at(-1) : null };
});
