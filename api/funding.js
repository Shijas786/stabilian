import { account, endpoint } from '../lib/http.mjs';
import { registeredVault } from '../lib/vault.mjs';
import { balance, server, sym, view } from '../scripts/stellar.mjs';

export function fundingQuote({ terms, status }, now, market, provider, available) {
  const { max_payout: collateral, premium, trigger_price, funding_deadline, borrower } = terms;
  const open = status[0] === 'AwaitingFunding' && now <= funding_deadline;
  const triggered = market == null ? null : market <= trigger_price;
  return {
    terms, status: status[0], open, market, triggered, provider, available,
    utilizationBps: available ? (collateral * 10000n + available - 1n) / available : null,
    premiumBps: premium * 10000n / collateral, maximumLoss: collateral - premium,
    canFund: Boolean(open && triggered === false && provider && provider !== borrower && available >= collateral),
  };
}

export const GET = endpoint(async params => {
  const vault = params.get('vault');
  const index = params.get('index');
  const provider = params.has('provider') ? account(params.get('provider')) : null;
  const policy = await registeredVault(index, vault);
  const [available, market, ledger] = await Promise.all([
    provider ? balance(provider) : null,
    view(policy.terms.market.oracle_guard, 'price', sym('XLM')).catch(() => null),
    server.getLatestLedger(),
  ]);
  return {
    network: 'testnet', index, vault, ledger: ledger.sequence,
    ...fundingQuote(policy, BigInt(ledger.closeTime), market, provider, available),
  };
});
