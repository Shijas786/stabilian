import { randomBytes } from 'node:crypto';
import { Contract, scValToNative } from '@stellar/stellar-sdk';
import { strict as assert } from 'node:assert';
import { setTimeout as delay } from 'node:timers/promises';
import deployment from '../deployment.json' with { type: 'json' };
import {
  addr,
  balance,
  bytes,
  i128,
  invoke,
  market,
  pool,
  roles,
  server,
  struct,
  sym,
  u32,
  u64,
  nearTrigger,
  untilTriggered,
  unit,
  usdc,
  vec,
  view,
  write,
  xlm,
} from './stellar.mjs';

const { deployments } = deployment;
const { borrower, provider } = roles();
const owner = borrower.publicKey();
const seller = provider.publicKey();
const guard = deployments.guard.address;
const factory = deployments.factory.address;
const request = (asset, kind, amount) =>
  struct({ address: addr(asset), request_type: u32(kind), amount: i128(amount) });
const result = { factory, guard, borrower: owner, provider: seller, transactions: {} };
const save = () => write('evidence.json', result);
async function act(label, signer, id, method, ...args) {
  const tx = await invoke(signer, id, method, ...args);
  result.transactions[label] = { contract: id, method, ...tx };
  save();
  return tx.value;
}

const position = () => view(pool, 'get_positions', addr(owner));
const index = (await view(pool, 'get_reserve', addr(usdc))).config.index;
const debt = async () => (await position()).liabilities[index] || 0n;
const now = () => Math.floor(Date.now() / 1000);
const premium = unit;
const payout = 20n * unit;

const price = await view(guard, 'price', sym('XLM'));
result.initialPrice = price;
const strictGuard = deployments.strictGuard.address;
await assert.rejects(view(strictGuard, 'price', sym('XLM')), (error) => {
  result.staleCheck = { strictGuard, reason: error.message };
  return error.message.includes('Error(Contract, #5)');
});
result.staleCheck.ledger = (await server.getLatestLedger()).sequence;
const reserve = await view(pool, 'get_reserve', addr(usdc));
const outstanding = (await debt()) * reserve.data.d_rate / 1_000_000_000_000n;
if (outstanding <= payout * 2n) {
  result.opening = { xlm: outstanding ? 0n : 1000n * unit, borrow: 60n * unit - outstanding };
  await act(
    'open',
    borrower,
    pool,
    'submit',
    addr(owner),
    addr(owner),
    addr(owner),
    vec(...(result.opening.xlm ? [request(xlm, 2, result.opening.xlm)] : []),
      request(usdc, 4, result.opening.borrow)),
  );
}
result.initialPosition = await position();
assert.ok((await debt()) > 0n);

async function fund(label, trigger, seconds) {
  const start = now();
  const terms = { trigger, premium, payout, deadline: start + 60, expiry: start + seconds, grace: 10 };
  result[label] = { terms };
  const policy = await act(
    `${label}Create`,
    borrower,
    factory,
    'create_policy',
    bytes(randomBytes(32)),
    struct({
      borrower: addr(owner),
      market: market(guard),
      trigger_price: i128(trigger),
      premium: i128(premium),
      max_payout: i128(payout),
      funding_deadline: u64(terms.deadline),
      expires_at: u64(terms.expiry),
      expiry_grace_period: u64(terms.grace),
    }),
  );
  console.log(label, policy);
  result[label].references = await view(policy, 'payment_refs');
  const providerBefore = await balance(seller);
  await act(`${label}Deposit`, borrower, policy, 'deposit_premium');
  assert.equal(await balance(policy), premium);
  await act(`${label}Fund`, provider, policy, 'fund', addr(seller));
  const collateral = await balance(policy);
  assert.equal(collateral, payout);
  const providerFunded = await balance(seller);
  assert.equal(providerFunded, providerBefore + premium - payout);
  Object.assign(result[label], { policy, providerBefore, providerFunded, collateral });
  save();
  return policy;
}

// A provider cannot be made to fund a vault the borrower could settle at once.
{
  const start = now();
  const rejected = await act('rejectedCreate', borrower, factory, 'create_policy', bytes(randomBytes(32)), struct({
    borrower: addr(owner), market: market(guard), trigger_price: i128((price * 105n) / 100n),
    premium: i128(premium), max_payout: i128(payout), funding_deadline: u64(start + 60),
    expires_at: u64(start + 600), expiry_grace_period: u64(10),
  }));
  await act('rejectedDeposit', borrower, rejected, 'deposit_premium');
  await assert.rejects(view(rejected, 'fund', addr(seller)), /Error\(Contract, #15\)/);
  await delay(Math.max(0, start + 66 - now()) * 1000);
  await act('rejectedCancel', borrower, rejected, 'cancel_unfunded');
  assert.equal(await balance(rejected), 0n);
  result.rejected = { policy: rejected, reason: 'Error(Contract, #15)' };
  save();
}

// One tick under the live feed, then wait for the market itself to cross it.
const triggered = await fund('triggered', await nearTrigger(guard), 3600);
result.triggered.crossed = await untilTriggered(guard, result.triggered.terms.trigger);
const before = await debt();
await act('settle', borrower, triggered, 'settle');
const after = await debt();
const settled = await view(triggered, 'get');
assert.ok(after < before);
assert.equal(settled.repaid, payout);
assert.equal(await balance(triggered), 0n);
Object.assign(result.triggered, { before, after, settled });
save();
console.log('Blend debt shares', before, '->', after);
const expiring = await fund('expiring', price / 2n, 75);
await assert.rejects(view(expiring, 'settle'), /Error\(Contract, #8\)/);
const { expiry, grace } = result.expiring.terms;
await delay(Math.max(0, expiry + grace + 8 - now()) * 1000);
if (process.env.SHIELD_RELAY_URL) {
  const func = new Contract(expiring).call('expire').body.invokeHostFunctionOp.hostFunction;
  const response = await fetch(process.env.SHIELD_RELAY_URL, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ func: func.toXdr('base64'), auth: [] }),
  });
  assert.ok(response.ok, `Expiry sponsor HTTP ${response.status}`);
  const { data: { hash } } = await response.json();
  const tx = await server.pollTransaction(hash, { attempts: 40 });
  assert.equal(tx.status, 'SUCCESS');
  result.transactions.expire = { contract: expiring, method: 'expire', hash, ledger: tx.ledger,
    value: tx.returnValue && scValToNative(tx.returnValue), sponsored: true };
} else {
  await act('expire', provider, expiring, 'expire');
}
result.expiring.providerAfter = await balance(seller);
assert.equal(result.expiring.providerAfter, result.expiring.providerFunded + payout);
assert.equal(await balance(expiring), 0n);
result.expiring.final = await view(expiring, 'get');
save();
console.log('Repayment and provider refund verified.');
