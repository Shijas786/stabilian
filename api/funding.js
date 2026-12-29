import { account, endpoint } from '../lib/http.mjs';
import { registeredVault } from '../lib/vault.mjs';
import { healthReading, readPosition } from '../lib/risk.mjs';
import { preview } from '../lib/underwriting.mjs';
import { addr, balance, i128, server, sym, view } from '../scripts/stellar.mjs';
import { marketForVault } from '../lib/markets.mjs';

export async function fundingQuote({ terms, status }, now, market, provider, available, preflight) {
  const { max_payout: collateral, premium, trigger_price, funding_deadline, borrower } = terms;
  const open = status[0] === 'AwaitingFunding' && now <= funding_deadline;
  const triggered = market == null ? null : market <= (trigger_price < 0n ? -trigger_price : trigger_price);
  const eligible = open && triggered === false && provider && provider !== borrower && available >= collateral;
  // Simulate the exact call: the borrower may have repaid or removed collateral since deposit.
  const canFund = eligible ? await preflight().then(() => true, () => false) : false;
  return {
    terms, status: status[0], open, market, triggered, provider, available,
    utilizationBps: available ? (collateral * 10000n + available - 1n) / available : null,
    premiumBps: premium * 10000n / collateral, maximumLoss: collateral - premium,
    canFund,
  };
}

export const GET = endpoint(async params => {
  const vault = params.get('vault');
  const index = params.get('index');
  const provider = params.has('provider') ? account(params.get('provider')) : null;
  const policy = await registeredVault(index, vault);
  const { terms, status: [state] } = policy;
  const market = policy.market ?? marketForVault(terms);
  if (!market) throw new Error('Unknown vault market');
  const health = terms.trigger_price < 0n;
  const [available, reading, ledger, locked, position, receipt] = await Promise.all([
    provider ? balance(provider, market.debt) : null,
    health ? healthReading(vault) : view(market.guard, 'quote', sym(market.oracleAsset))
      .then(quote => ({ quote })).catch(() => ({})),
    server.getLatestLedger(),
    balance(vault, market.debt),
    state === 'AwaitingFunding' ? readPosition(terms.borrower, undefined, market).catch(() => null) : null,
    health && state === 'Triggered' ? view(vault, 'receipt') : null,
  ]);
  const { quote, code: riskStatus } = reading;
  const plan = position && preview(position, terms.trigger_price, terms.max_payout, terms.expires_at, market);
  const result = await fundingQuote(policy, BigInt(ledger.closeTime), quote?.[0] ?? null, provider, available,
    async () => {
      if (health && !plan) throw Error('No health minimum');
      return health ? view(vault, 'fund_health', addr(provider), i128(-terms.trigger_price), i128(plan.minimum)) :
        view(vault, 'fund', addr(provider));
    });
  return {
    network: 'testnet', index, vault, marketId: market.id,
    marketConfig: {
      id: market.id, oracleAsset: market.oracleAsset,
      collateralSymbol: market.collateralSymbol, debtSymbol: market.debtSymbol,
    },
    ledger: ledger.sequence, timestamp: ledger.closeTime,
    locked, riskStatus, quoteTime: quote?.[1] ?? null, plan, receipt, ...result,
  };
});
