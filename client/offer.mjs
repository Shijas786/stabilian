import { Address, nativeToScVal } from '@stellar/stellar-sdk';
import { number, price } from './portfolio.mjs';

export const triggerLabel = (t, asset = 'XLM') =>
  BigInt(t) < 0n ? `Blend ≤ ${number(-BigInt(t))}` : `${asset} ≤ ${price(t)}`;
export const testPriceNotice = 'Blend uses a test price that does not follow the market. A market drop alone may not trigger a health payout.';
export const healthRules = 'Health is checked through expiry, not during grace. More debt shares, fewer collateral shares or another asset can block settlement.';
export const healthNotice = `Blend’s test price does not track the market. ${healthRules}`;

export function reviewedFunding(reviewed, fresh) {
  if (!reviewed?.canFund || !fresh?.canFund || reviewed.provider !== fresh.provider ||
      reviewed.marketId !== fresh.marketId || JSON.stringify(reviewed.terms) !== JSON.stringify(fresh.terms)) return null;
  const trigger = BigInt(reviewed.terms.trigger_price);
  const minimum = reviewed.plan?.minimum;
  if (trigger < 0n) {
    // Interest moves the projection between ledgers. Only the reviewed floor binds the provider.
    if (minimum == null || BigInt(minimum) <= -trigger || fresh.market == null ||
        BigInt(fresh.market) < BigInt(minimum)) return null;
  } else if (reviewed.plan?.meetsTarget !== fresh.plan?.meetsTarget ||
      reviewed.plan?.suggested !== fresh.plan?.suggested) return null;
  return fundingArgs(reviewed.provider, trigger, minimum);
}

export function fundingArgs(provider, trigger, minimum) {
  const address = new Address(provider).toScVal();
  const arg = value => nativeToScVal(BigInt(value), { type: 'i128' });
  return BigInt(trigger) < 0n ? ['fund_health', address, arg(-BigInt(trigger)), arg(minimum)] : ['fund', address];
}

export function riskRows(plan, premium, payout) {
  const rows = [['Premium / limit', `${number(BigInt(premium) * 10000n / BigInt(payout), 2)}%`]];
  if (!plan) return [...rows, ['Projection', 'Unavailable']];
  const hf = value => value == null ? 'Debt free' : number(value, plan.decimals);
  if (plan.minimum != null) rows.push(['Min health to fund', number(plan.minimum)]);
  return [...rows, ['Blend health now', hf(plan.currentHealth)],
    [`Assumed Blend ${plan.collateralSymbol ?? 'XLM'} drop`, `${number(plan.dropBps, 2)}%`],
    ['Health at drop → paid', `${hf(plan.stressedHealth)} → ${hf(plan.afterHealth)}`],
    ['USDC needed for 1.5', plan.repayUsdc == null ? 'Not reachable' : number(plan.repayUsdc)],
    ['Payout shortfall', plan.shortfall == null ? 'Cannot reach target' :
      BigInt(plan.shortfall) ? `Warning: ${number(plan.shortfall)} USDC` : 'None at this drop'],
    ['Suggested premium', `${number(plan.suggested)} USDC · ${number(plan.suggestedBps, 2)}%`],
    ['Pricing guide', `${BigInt(premium) < BigInt(plan.suggested) ? 'Below guide' : 'Meets guide'} · based on drop and duration, not payout odds`]];
}
