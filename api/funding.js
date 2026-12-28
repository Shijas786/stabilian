import { account, endpoint } from '../lib/http.mjs';
import { registeredVault } from '../lib/vault.mjs';
import { addr, balance, server, sym, view } from '../scripts/stellar.mjs';

export async function fundingQuote({ terms, status }, now, market, provider, available, preflight) {
  const { max_payout: collateral, premium, trigger_price, funding_deadline, borrower } = terms;
  const open = status[0] === 'AwaitingFunding' && now <= funding_deadline;
  const triggered = market == null ? null : market <= trigger_price;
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
  const [available, quote, ledger, locked] = await Promise.all([
    provider ? balance(provider) : null,
    view(policy.terms.market.oracle_guard, 'quote', sym('XLM')).catch(() => null),
    server.getLatestLedger(),
    balance(vault),
  ]);
  return {
    network: 'testnet', index, vault, ledger: ledger.sequence, timestamp: ledger.closeTime,
    locked, quoteTime: quote?.[1] ?? null,
    ...await fundingQuote(policy, BigInt(ledger.closeTime), quote?.[0] ?? null, provider, available,
      () => view(vault, 'fund', addr(provider))),
  };
});
