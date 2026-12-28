import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import deployment from '../deployment.json' with { type: 'json' };
import faucet from '../faucet.json' with { type: 'json' };

const address = value => new Address(value).toScVal();
const integer = (value, type = 'i128') => nativeToScVal(BigInt(value), { type });
const struct = values => xdr.ScVal.scvMap(Object.keys(values).sort().map(key =>
  new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val: values[key] })));
const request = (asset, kind, amount) => struct({
  address: address(asset), amount: integer(amount), request_type: nativeToScVal(kind, { type: 'u32' }),
});

export function claim(wallet, owner) {
  return wallet.invoke(faucet.address, 'claim', address(owner));
}

export function openLoan(wallet, owner, collateral, debt) {
  const account = address(owner);
  return wallet.invoke(deployment.pool, 'submit', account, account, account, xdr.ScVal.scvVec([
    request(deployment.xlm, 2, collateral), request(deployment.usdc, 4, debt),
  ]));
}

export function createPolicy(wallet, owner, { premium, payout, trigger, deadline, expiry, grace }) {
  if (deadline <= Math.floor(Date.now() / 1000) + 30) throw Error('Quote expired. Refresh your position.');
  const salt = xdr.ScVal.scvBytes(crypto.getRandomValues(new Uint8Array(32)));
  return wallet.invoke(deployment.deployments.factory.address, 'create_policy', salt, struct({
    borrower: address(owner),
    market: struct({
      collateral: address(deployment.xlm), payout_asset: address(deployment.usdc),
      pool: address(deployment.pool), oracle_asset: xdr.ScVal.scvSymbol('XLM'),
      oracle_guard: address(deployment.deployments.guard.address),
    }),
    premium: integer(premium), max_payout: integer(payout), trigger_price: integer(trigger),
    funding_deadline: integer(deadline, 'u64'), expires_at: integer(expiry, 'u64'),
    expiry_grace_period: integer(grace, 'u64'),
  }));
}

export function rebalance(wallet, owner, action, amount) {
  if (!['repayUsdc', 'addXlm'].includes(action) || BigInt(amount) <= 0n) {
    throw new Error('Choose a positive repayment or collateral top-up');
  }
  const repay = action === 'repayUsdc';
  const account = address(owner);
  const change = request(repay ? deployment.usdc : deployment.xlm, repay ? 5 : 2, amount);
  return wallet.invoke(deployment.pool, 'submit', account, account, account, xdr.ScVal.scvVec([change]));
}
