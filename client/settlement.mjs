import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { defaultMarket, marketById } from '../lib/markets.mjs';

const address = id => new Address(id).toScVal();
function invocation(id, functionName, args, subInvocations = []) {
  const call = new xdr.InvokeContractArgs({
    contractAddress: new Address(id).toScAddress(), functionName, args,
  });
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call),
    subInvocations,
  });
}

// Construct locally, even when the barrier prevents simulation. No arbitrary
// invocation supplied by the scheduler is ever presented for signature.
export function settlement(vault, borrower, payout, auction = false, config = defaultMarket) {
  config = typeof config === 'string' ? marketById(config) : config;
  if (!config) throw new Error('Unknown market');
  const amount = BigInt(payout);
  if (amount <= 0n) throw new Error('Invalid payout');
  const request = (asset, value, kind) => nativeToScVal({
    address: address(asset), amount: nativeToScVal(value, { type: 'i128' }),
    request_type: nativeToScVal(kind, { type: 'u32' }),
  }, { type: { address: ['symbol'], amount: ['symbol'], request_type: ['symbol'] } });
  const requests = [request(config.debt, amount, 5)];
  if (auction) requests.push(request(borrower, 0n, 9));
  const repay = invocation(config.pool, 'submit', [
    address(borrower), address(vault), address(vault), xdr.ScVal.scvVec(requests),
  ]);
  return invocation(vault, 'settle', [], [repay]);
}

export function unsignedEntry(borrower, rootInvocation, expiration) {
  const nonce = crypto.getRandomValues(new BigInt64Array(1))[0];
  const credentials = new xdr.SorobanAddressCredentials({
    address: new Address(borrower).toScAddress(), signatureExpirationLedger: expiration,
    nonce, signature: xdr.ScVal.scvVoid(),
  });
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(credentials), rootInvocation,
  });
}
