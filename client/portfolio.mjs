import { health7, pairOnly, maxMinutes } from '../lib/underwriting.mjs';
import { defaultMarket, marketById, markets } from '../lib/markets.mjs';
import { reasons, providerMessage } from '../lib/alerts.mjs';

export const units = 10000000n;
export const now = () => Math.floor(Date.now() / 1000);
export const short = value => `${value.slice(0, 5)}…${value.slice(-5)}`;
export const date = value => new Date(Number(value) * 1000).toLocaleString();
export function number(value, places = 7, precision = 7) {
  if (value == null) return '—';
  const digits = String(value).padStart(places + 1, '0');
  const integer = digits.slice(0, digits.length - places);
  const decimal = digits.slice(integer.length);
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: precision }).format(`${integer}.${decimal}`);
}
export function balanceAmount(value, places = 7) {
  if (value == null) return '—';
  const raw = BigInt(value);
  const absolute = raw < 0n ? -raw : raw;
  const scale = 10n ** BigInt(places);
  const integer = absolute / scale;
  const fraction = places ? `.${String(absolute % scale).padStart(places, '0')}` : '';
  const decimal = `${raw < 0n ? '-' : ''}${integer}${fraction}`;
  const format = integer ? { maximumFractionDigits: 2 } : { maximumSignificantDigits: 4 };
  return new Intl.NumberFormat('en-US', format).format(decimal);
}
export const price = (value, places = 7) => value == null ? '—' : `$${number(value, places)}`;

export function amount(value, allowZero = false) {
  if (!/^\d{1,11}(\.\d{1,7})?$/.test(value)) throw Error('Use a decimal with up to seven decimal places.');
  const [integer, fraction = ''] = value.split('.');
  const raw = BigInt(integer) * units + BigInt(fraction.padEnd(7, '0'));
  if (!allowZero && !raw) throw Error('Enter a positive amount.');
  return raw;
}

export function repaymentLimit(debt, available) {
  const balance = BigInt(available);
  const owed = BigInt(debt);
  const buffered = owed + (owed + 999n) / 1000n;
  return buffered < balance ? buffered : balance;
}

export function marketMismatch(position, market = marketById(position.marketId) ?? defaultMarket) {
  if (!Array.isArray(position.reserves)) return false;
  const debt = BigInt(position.debtBalance ?? position.usdcDebt ?? 0);
  const collateral = BigInt(position.collateralBalance ?? position.xlmCollateral ?? 0);
  return debt > 0n && !collateral;
}

export function collateralMarket(position, market = marketById(position.marketId) ?? defaultMarket) {
  if (position.pool && position.pool !== market.pool) return null;
  const held = new Set((position.reserves ?? [])
    .filter(row => BigInt(row.supplied) > 0n).map(row => row.asset));
  return markets.find(candidate => candidate.id !== market.id && candidate.pool === market.pool &&
    candidate.debt === market.debt && held.has(candidate.collateral)) ?? null;
}

export function healthTriggerReason(position, market = marketById(position.marketId) ?? defaultMarket) {
  if (Array.isArray(position.reserves) && pairOnly(position, market)) return null;
  return `Health triggers need ${market.collateralSymbol} as the only collateral and ${market.debtSymbol} as the only debt.`;
}

export function heldCollateral(position) {
  return (position.reserves ?? []).filter(row => BigInt(row.supplied) > 0n);
}

export function phase({ state }, time = now()) {
  const { status: [status], terms } = state;
  if (status === 'AwaitingFunding') return time > +terms.funding_deadline ? 'Refundable' : 'Open';
  if (status === 'AwaitingPremium') return time > +terms.funding_deadline ? 'Lapsed' : 'Deposit due';
  if (status === 'Active') {
    if (time > +terms.expires_at + +terms.expiry_grace_period) return 'Unlockable';
    if (time > +terms.expires_at) return 'In grace';
  }
  return status;
}

export function healthIssue(row, position, provider = false) {
  if (BigInt(row.state.terms.trigger_price ?? 0) >= 0n) return null;
  if (position && row.market && !pairOnly(position, row.market)) return reasons.invalidPosition;
  const code = row.riskStatus;
  if (code === 'eligible') return null;
  if (!code || code === 'unavailable' || !reasons[code]) return 'Health cover unverified. Refresh to retry.';
  return provider ? providerMessage(code, reasons[code]) : reasons[code];
}

export function totals(policies, owner, provider, time = now(), position = null) {
  const mine = policies.filter(({ state }) =>
    (provider ? state.provider : state.terms.borrower) === owner);
  const sum = (rows, f) => rows.reduce((total, row) => total + BigInt(f(row.state)), 0n);
  const funded = mine.filter(row => phase(row, time) === 'Active' &&
    BigInt(row.locked) >= BigInt(row.state.terms.max_payout));
  const paused = funded.filter(row => healthIssue(row, position, provider));
  const active = funded.filter(row => !paused.includes(row));
  return {
    mine, active, paused,
    covered: sum(active, state => state.terms.max_payout),
    locked: sum(mine.filter(row => row.state.status[0] === 'Active'), state => state.terms.max_payout),
    premium: sum(mine.filter(row => row.state.provider), state => state.terms.premium),
    repaid: sum(mine, state => state.repaid),
  };
}

export function visiblePolicies(rows, filter, owner, provider, time = now()) {
  if (filter === 'owner') return totals(rows, owner, provider, time).mine;
  if (filter === 'open') return rows.filter(row =>
    phase(row, time) === 'Open' && row.state.terms.borrower !== owner);
  if (filter === 'all') return rows.filter(row => {
    const closedUnfunded = !row.state.funded_at &&
      (row.state.status[0] === 'Cancelled' || ['Refundable', 'Lapsed'].includes(phase(row, time)));
    return !closedUnfunded;
  });
  return rows;
}

export function policyTerms(input, position, available, market = marketById(position.marketId) ?? defaultMarket) {
  const premium = amount(input.premium);
  const payout = amount(input.payout);
  const trigger = input.health ? -amount(input.trigger) : amount(input.trigger);
  const debtBalance = BigInt(position.debtBalance ?? position.usdcDebt);
  const collateralBalance = BigInt(position.collateralBalance ?? position.xlmCollateral);
  if (input.health) {
    const reason = healthTriggerReason(position, market);
    if (reason) throw Error(reason);
    if (-trigger <= units || -trigger > 2n * units || -trigger >= health7(position))
      throw Error('Choose health above 1, up to 2 and below current health.');
  } else if (!position.market || trigger >= BigInt(position.market.price)) throw Error('Set a trigger below the current protection feed.');
  if (premium >= payout || premium > BigInt(available)) throw Error('Premium must fit your balance and be less than the payout.');
  if (payout > debtBalance || !collateralBalance)
    throw Error(`Payout requires enough Blend ${market.debtSymbol} debt and ${market.collateralSymbol} collateral.`);
  const minutes = Number(input.minutes);
  if (!Number.isInteger(minutes) || minutes < 10 || minutes > maxMinutes) throw Error('Choose 10 minutes to just under 6 days (143.9 hours).');
  const start = Number(position.timestamp);
  return { premium, payout, trigger, deadline: start + Math.min(86400, minutes * 30), expiry: start + minutes * 60, grace: 120 };
}
