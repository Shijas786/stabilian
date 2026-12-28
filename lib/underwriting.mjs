import { snapshotPlan } from './plan.mjs';
import deployment from '../deployment.json' with { type: 'json' };

export const watchWindow = 6 * 86400;
export const maxMinutes = (watchWindow - 120) / 60;
export const health7 = p => BigInt(p.healthFactor ?? 0) * 10000000n / 10n ** BigInt(p.decimals);

export function pairOnly(position) {
  return position.reserves.every(r => (!BigInt(r.b) || r.asset === deployment.xlm) &&
    (!BigInt(r.d) || r.asset === deployment.usdc));
}

export function preview(position, trigger, payout, expiry) {
  const health = trigger < 0n;
  const current = health ? health7(position) : BigInt(position.market?.price ?? 0);
  if (!current || (health && !pairOnly(position))) return null;
  const level = health ? -trigger : trigger;
  // For price policies the two feeds need not move in lockstep. This is a
  // proportional shock, not an estimate of Blend's price at execution.
  const dropBps = current > level ? ((current - level) * 10000n + current - 1n) / current : 0n;
  const xlm = position.reserves.find(r => r.asset === deployment.xlm);
  if (!xlm || BigInt(xlm.price) * (10000n - dropBps) < 10000n) return null;
  const plan = snapshotPlan(position, { dropBps, targetBps: 15000n, payout });
  if (!plan) return null;
  const days = (BigInt(expiry) - BigInt(position.timestamp) + 86399n) / 86400n;
  const riskBps = dropBps < 500n ? 1000n : dropBps < 1500n ? 500n : 200n;
  const suggestedBps = riskBps + (days > 1n ? (days - 1n) * 25n : 0n);
  const suggested = (payout * suggestedBps + 9999n) / 10000n;
  const shortfall = plan.repayUsdc == null ? null :
    plan.repayUsdc > plan.payout ? plan.repayUsdc - plan.payout : 0n;
  return { ...plan, decimals: position.decimals, currentHealth: position.healthFactor,
    shortfall, suggested, suggestedBps, minimum: health ? current - (current - level) / 100n : null };
}
