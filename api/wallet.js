import { account, endpoint, Invalid } from '../lib/http.mjs';
import { addr, balance, view } from '../scripts/stellar.mjs';
import { marketById } from '../lib/markets.mjs';

export const GET = endpoint(async params => {
  const address = account(params.get('address'));
  const market = marketById(params.get('market'));
  if (!market) throw new Invalid('Unknown market');
  // An account that was never funded, or has no USDC trustline, holds zero.
  const held = read => read.catch(error => {
    if (/Error\(Contract, #\d+\)/.test(error.message)) return 0n;
    throw error;
  });
  const faucet = market.faucet;
  const [collateral, debt, claimed, stock, tokens] = await Promise.all([
    held(view(market.collateral, 'balance', addr(address))), held(balance(address, market.debt)),
    faucet ? view(faucet, 'claimed', addr(address)) : false,
    faucet ? view(market.collateral, 'balance', addr(faucet)) : 0n,
    faucet ? balance(faucet, market.debt) : 0n,
  ]);
  return {
    address, marketId: market.id, collateral, collateralSymbol: market.collateralSymbol,
    debt, debtSymbol: market.debtSymbol, usdc: debt,
    claimed, stocked: stock >= 500000000n && tokens >= 50000000n, canClaim: Boolean(faucet),
  };
});
