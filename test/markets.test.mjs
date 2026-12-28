import assert from 'node:assert/strict';
import test from 'node:test';
import { Address, Contract, scValToNative, xdr } from '@stellar/stellar-sdk';
import { GET as policies } from '../api/policies.js';
import { GET as position } from '../api/position.js';
import { GET as wallet } from '../api/wallet.js';
import { defaultMarket, marketById } from '../lib/markets.mjs';
import { validate } from '../lib/sponsor.mjs';
import { portfolio, protectionPlan } from '../lib/plan.mjs';
import { settlement } from '../client/settlement.mjs';
import deployment from '../deployment.json' with { type: 'json' };
import { addr, bytes, i128, market as marketScVal, struct, u32, unit, vec } from '../scripts/stellar.mjs';
import { Invalid } from '../lib/http.mjs';

const user = deployment.deployer;
const invoke = (id, method, ...args) =>
  new Contract(id).call(method, ...args).body.invokeHostFunctionOp.hostFunction;
const encode = value => value.toXdr('base64');
const authorize = host => encode(new xdr.SorobanAuthorizationEntry({
  credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({
    address: new Address(user).toScAddress(), nonce: 1n, signatureExpirationLedger: 123,
    signature: vec(u32(1)),
  })),
  rootInvocation: new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(host.invokeContract),
    subInvocations: [],
  }),
}));

test('market APIs reject unknown ids before reading the network', async () => {
  const query = new URLSearchParams({ address: user, market: 'unknown-market' });
  for (const handler of [position, wallet]) {
    assert.equal((await handler(new Request(`https://example.org/?${query}`))).status, 400);
  }
  assert.equal((await policies(new Request('https://example.org/?market=unknown-market'))).status, 400);
});

test('sponsor rejects a factory request using another market pool', async () => {
  const stabilian = marketById('stabilian-xlm');
  assert.ok(stabilian.pool && stabilian.factory);
  assert.notEqual(stabilian.pool, defaultMarket.pool);
  const terms = struct({
    borrower: addr(user),
    market: marketScVal(stabilian.guard, stabilian),
  });
  const host = invoke(defaultMarket.factory, 'create_policy', bytes(Buffer.alloc(32)), terms);
  await assert.rejects(validate({ func: encode(host), auth: [authorize(host)] }), Invalid);
});

const row = (asset, b, d, price = unit) => ({
  reserve: {
    asset, scalar: unit, config: { c_factor: 9000000, l_factor: 9500000 },
    data: { b_rate: 1000000000001n, d_rate: 1000000000001n },
  },
  quote: { price, timestamp: 100n },
  b, d,
});

test('portfolio and health planner use wETH as the selected collateral', () => {
  const market = marketById('testnet-weth');
  const collateral = row(market.collateral, 10n * unit, 0n, 2500n * unit);
  const debt = row(market.debt, 0n, 1000n * unit);
  const position = portfolio([collateral, debt], 7, 100n, market);
  assert.equal(position.marketId, market.id);
  assert.equal(position.collateralSymbol, 'wETH');
  assert.equal(position.collateralBalance, 10n * unit);
  assert.equal(position.debtBalance, 1000n * unit + 1n);
  assert.ok(position.collateralThreshold > 0n);
  assert.equal(position.xlmThreshold, null);
  const plan = protectionPlan([collateral, debt], 7, 100n,
    { dropBps: 9800n, targetBps: 15000n, payout: 0n }, market);
  assert.equal(plan.stressedBlendPrice, 50n * unit);
  assert.ok(plan.addCollateral > 0n);
});

test('settlement approval targets the pool registered by the selected vault market', () => {
  const market = marketById('stabilian-xlm');
  const root = settlement(defaultMarket.factory, user, unit, false, market);
  const call = root.subInvocations[0].function.contractFn;
  assert.equal(Address.fromScAddress(call.contractAddress).toString(), market.pool);
  const request = scValToNative(call.args[3])[0];
  assert.equal(request.address, market.debt);
});
