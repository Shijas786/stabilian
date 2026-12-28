import assert from 'node:assert/strict';
import test from 'node:test';
import { Address, Contract, xdr } from '@stellar/stellar-sdk';
import { GET as policies } from '../api/policies.js';
import { GET as position } from '../api/position.js';
import { POST as relay } from '../api/relay.js';
import { GET as funding } from '../api/funding.js';
import { fundingLink, writeFundingTag } from '../public/funding-link.js';
import deployment from '../deployment.json' with { type: 'json' };
import faucet from '../faucet.json' with { type: 'json' };
import { Invalid } from '../lib/http.mjs';
import { validate } from '../lib/sponsor.mjs';
import { defaultMarket, marketFields } from '../lib/markets.mjs';
import { addr, i128, pool, struct, u32, usdc, vec, xlm } from '../scripts/stellar.mjs';

const user = deployment.deployer;
const factory = deployment.deployments.factory.address;
const contract = deployment.deployments.guard.address;
const invoke = (id, method, ...args) =>
  new Contract(id).call(method, ...args).body.invokeHostFunctionOp.hostFunction;
const encode = obj => obj.toXdr('base64');

test('funding links contain only the canonical app and immutable policy reference', async () => {
  const link = fundingLink(5n, contract);
  assert.equal(link, `https://stabilian.vercel.app/?fund=5&vault=${contract}`);
  assert.throws(() => fundingLink(0, contract));
  assert.throws(() => fundingLink(5, contract + '&amount=1000'));
  const records = [];
  globalThis.NDEFReader = class { async write(message) { records.push(...message.records); } };
  try {
    assert.equal(await writeFundingTag('5', contract), link);
    assert.deepEqual(records, [{ recordType: 'url', data: link }]);
  } finally {
    delete globalThis.NDEFReader;
  }
  for (const query of [`index=0&vault=${contract}`, `index=1&vault=${user}`]) {
    assert.equal((await funding(new Request(`https://example.org/?${query}`))).status, 400);
  }
});

test('stress inputs reject malformed percentages, payouts and out of range targets', async () => {
  for (const query of ['targetBps=-1', 'dropBps=10000', 'payout=4.5', 'targetBps=9999']) {
    assert.equal((await position(new Request(`https://example.org/?address=${user}&${query}`))).status, 400);
  }
});
const authorize = (host, source = false) => encode(new xdr.SorobanAuthorizationEntry({
  credentials: source ? xdr.SorobanCredentials.sorobanCredentialsSourceAccount() :
    xdr.SorobanCredentials.sorobanCredentialsAddress(new xdr.SorobanAddressCredentials({
      address: new Address(user).toScAddress(), nonce: 1n, signatureExpirationLedger: 123,
      signature: vec(u32(1)),
    })),
  rootInvocation: new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(host.invokeContract),
    subInvocations: [],
  }),
}));

test('API rejects malformed addresses, cursors and relay payloads before RPC', async () => {
  for (const address of ['', 'not-an-address', user.slice(1)]) {
    assert.equal((await position(new Request(`https://example.org/?address=${address}`))).status, 400);
  }
  for (const before of ['0', '-1', '2e4', '', '1.5', '1'.repeat(21)]) {
    assert.equal((await policies(new Request(`https://example.org/?before=${before}`))).status, 400);
  }
  for (const body of ['null', '{', '{}', 'x'.repeat(60001), '{"func":"!","auth":[]}']) {
    assert.equal((await relay(new Request('https://example.org/', { method: 'POST', body }))).status, 400);
  }
});

test('rejects mismatched authorization, source credentials and admin or transfer calls', async () => {
  const signed = invoke(contract, 'settle');
  for (const host of [invoke(factory, 'publish_policy_code'), invoke(usdc, 'transfer'), invoke(contract, 'get')]) {
    await assert.rejects(validate({ func: encode(host), auth: [authorize(host)] }), Invalid);
  }
  await assert.rejects(validate({ func: encode(signed), auth: [authorize(signed, true)] }), Invalid);
  await assert.rejects(validate({ func: encode(invoke(contract, 'deposit_premium')), auth: [authorize(signed)] }), Invalid);
  await assert.rejects(validate({ func: encode(signed), auth: [] }), Invalid);
});

test('sponsors only self-directed grants from the testnet faucet', async () => {
  const send = (...args) => {
    const host = invoke(faucet.address, 'claim', ...args);
    return validate({ func: encode(host), auth: [authorize(host)] });
  };
  await send(addr(user));
  await assert.rejects(send(addr(contract)), Invalid);
  await assert.rejects(send(addr(user), i128(1n)), Invalid);
});

test('sponsors only approved Blend assets, requests and recipients', async () => {
  const submit = (asset, type, amount = 1n, recipient = user) => {
    const host = invoke(pool, 'submit', addr(user), addr(user), addr(recipient),
      vec(struct({ address: addr(asset), amount: i128(amount), request_type: u32(type) })));
    return validate({ func: encode(host), auth: [authorize(host)] });
  };
  await submit(xlm, 2);
  await submit(usdc, 4);
  await submit(usdc, 5);
  for (const args of [[xlm, 4], [usdc, 2], [usdc, 9], [usdc, 4, 0n], [usdc, 4, 1n, contract]]) {
    await assert.rejects(submit(...args), Invalid);
  }
});

test('expiry and health funding check the vault code and signed funding limits', async () => {
  const payload = { func: encode(invoke(contract, 'expire')), auth: [] };
  const expected = deployment.uploads.policy.wasmHash;
  const rpc = (owner = factory, tag = 'policy-v1', hash = expected) => ({
    getContractInstance: async () => ({ executable: { type: 'contractExecutableExternalRef',
      externalRef: { executableOwner: new Address(owner).toScAddress(), tag } } }),
    getExternalRefWasmHash: async () => Buffer.from(hash, 'hex'),
    getVault: async () => ({ terms: { market: marketFields(defaultMarket) } }),
  });
  await validate(payload, rpc());
  const fund = (provider, trigger, floor) => {
    const host = invoke(contract, 'fund_health', addr(provider), i128(trigger), i128(floor));
    return validate({ func: encode(host), auth: [authorize(host)] }, rpc());
  };
  await fund(user, 11000000n, 12000000n);
  await assert.rejects(fund(contract, 11000000n, 12000000n), Invalid);
  await assert.rejects(fund(user, 11000000n, 11000000n), Invalid);
  await assert.rejects(fund(user, 10000000n, 12000000n), Invalid);
  for (const server of [rpc(contract), rpc(factory, 'policy-v2'), rpc(factory, 'policy-v1', '00'),
    { getContractInstance: async () => ({ executable: { type: 'contractExecutableWasm' } }) }]) {
    await assert.rejects(validate(payload, server), Invalid);
  }
});
