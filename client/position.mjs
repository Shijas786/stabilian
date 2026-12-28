import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import deployment from '../deployment.json' with { type: 'json' };

export function rebalance(wallet, owner, action, amount) {
  if (!['repayUsdc', 'addXlm'].includes(action) || BigInt(amount) <= 0n) {
    throw new Error('Choose a positive repayment or collateral top-up');
  }
  const repay = action === 'repayUsdc';
  const account = new Address(owner).toScVal();
  const request = nativeToScVal({
    address: new Address(repay ? deployment.usdc : deployment.xlm).toScVal(),
    amount: nativeToScVal(BigInt(amount), { type: 'i128' }),
    request_type: nativeToScVal(repay ? 5 : 2, { type: 'u32' }),
  }, { type: { address: ['symbol'], amount: ['symbol'], request_type: ['symbol'] } });
  return wallet.invoke(deployment.pool, 'submit', account, account, account, xdr.ScVal.scvVec([request]));
}
