import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { defaultMarket, marketFields } from '../lib/markets.mjs';

const address = value => new Address(value).toScVal();
const integer = (value, type = 'i128') => nativeToScVal(BigInt(value), { type });
const struct = values => xdr.ScVal.scvMap(Object.keys(values).sort().map(key =>
  new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val: values[key] })));
const request = (asset, kind, amount) => struct({
  address: address(asset), amount: integer(amount), request_type: nativeToScVal(kind, { type: 'u32' }),
});

export function claim(wallet, owner, market = defaultMarket) {
  if (!market.faucet) throw Error('No faucet is configured for this market.');
  return wallet.invoke(market.faucet, 'claim', address(owner));
}

export function openLoan(wallet, owner, collateral, debt, market = defaultMarket) {
  const account = address(owner);
  return wallet.invoke(market.pool, 'submit', account, account, account, xdr.ScVal.scvVec([
    request(market.collateral, 2, collateral), request(market.debt, 4, debt),
  ]));
}

export function createPolicy(wallet, owner, { premium, payout, trigger, deadline, expiry, grace }, market = defaultMarket) {
  if (deadline <= Math.floor(Date.now() / 1000) + 30) throw Error('Quote expired. Refresh your position.');
  const salt = xdr.ScVal.scvBytes(crypto.getRandomValues(new Uint8Array(32)));
  return wallet.invoke(market.factory, 'create_policy', salt, struct({
    borrower: address(owner),
    market: struct(Object.fromEntries(Object.entries(marketFields(market)).map(([key, value]) =>
      [key, key === 'oracle_asset' ? xdr.ScVal.scvSymbol(value) : address(value)]))),
    premium: integer(premium), max_payout: integer(payout), trigger_price: integer(trigger),
    funding_deadline: integer(deadline, 'u64'), expires_at: integer(expiry, 'u64'),
    expiry_grace_period: integer(grace, 'u64'),
  }));
}

export function rebalance(wallet, owner, action, amount, market = defaultMarket) {
  if (!['repayUsdc', 'addCollateral', 'addXlm'].includes(action) || BigInt(amount) <= 0n) {
    throw new Error('Choose a positive repayment or collateral top-up');
  }
  const repay = action === 'repayUsdc';
  const account = address(owner);
  const change = request(repay ? market.debt : market.collateral, repay ? 5 : 2, amount);
  return wallet.invoke(market.pool, 'submit', account, account, account, xdr.ScVal.scvVec([change]));
}
