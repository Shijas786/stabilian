import assert from 'node:assert/strict';
import test from 'node:test';
import { scValToNative } from '@stellar/stellar-sdk';
import { amount, number, phase, policyTerms, repaymentLimit, totals } from '../client/portfolio.mjs';
import { createPolicy, openLoan } from '../client/position.mjs';
import deployment from '../deployment.json' with { type: 'json' };

const input = { payout: '2', premium: '0.1', minutes: '60', trigger: '0.1' };
const position = {
  timestamp: Math.floor(Date.now() / 1000), market: { price: '1100000' },
  usdcDebt: '50000000', xlmCollateral: '400000000',
};
const terms = policyTerms(input, position, '1000000');
const vault = (state, locked = '200') => ({ locked, state: {
  terms: { borrower: 'owner', funding_deadline: '50', expires_at: '100', expiry_grace_period: '10',
    premium: '3', max_payout: '200' },
  provider: 'seller', repaid: '0', status: [state],
} });

test('amounts round trip without losing the smallest unit', () => {
  for (const value of ['0.0000001', '12345678901.0000001', '0.1']) {
    assert.equal(number(amount(value)).replaceAll(',', ''), value);
  }
  for (const bad of ['0', '1e2', '-1', '0.00000001', '1,000']) assert.throws(() => amount(bad));
});

test('repayment allows accrued interest but never exceeds the available USDC', () => {
  assert.equal(repaymentLimit('50000000', '60000000'), 50050000n);
  assert.equal(repaymentLimit('50000000', '50000001'), 50000001n);
  assert.equal(repaymentLimit('50000000', '40000000'), 40000000n);
  assert.equal(repaymentLimit('1', '5'), 2n);
  assert.equal(repaymentLimit('0', '5'), 0n);
});

test('policy review rejects invalid triggers, timers, premiums and excess payouts', () => {
  for (const changes of [{ minutes: '0' }, { minutes: '8639' }, { trigger: '0.11' },
    { payout: '5.0000001' }, { premium: '0.1000001' }, { premium: '2' }]) {
    assert.throws(() => policyTerms({ ...input, ...changes }, position, '1000000'));
  }
  assert.equal(terms.expiry, position.timestamp + 3600);
  const long = policyTerms({ ...input, minutes: '8638' }, position, '1000000');
  assert.equal(long.expiry + long.grace - position.timestamp, 6 * 86400);
  assert.equal(terms.deadline, position.timestamp + 1800);
});

test('only fully backed active policies count toward borrower coverage', () => {
  const rows = [vault('Active'), vault('Active', '199'), vault('Expired')];
  assert.equal(totals(rows, 'owner', false, 100).covered, 200n);
  assert.equal(totals(rows, 'owner', false, 101).covered, 0n);
  assert.equal(totals(rows, 'seller', true, 101).locked, 400n);
  assert.equal(totals(rows, 'seller', true, 101).premium, 9n);
  assert.equal(totals(rows, 'other', true, 101).premium, 0n);
});

test('deadline and grace periods remain inclusive', () => {
  assert.equal(phase(vault('AwaitingFunding'), 50), 'Open');
  assert.equal(phase(vault('AwaitingFunding'), 51), 'Refundable');
  assert.equal(phase(vault('Active'), 110), 'In grace');
  assert.equal(phase(vault('Active'), 111), 'Unlockable');
});

test('passkey calls bind the reviewed terms and loan to the signing account', () => {
  const wallet = { invoke: (...args) => args };
  const owner = deployment.deployer;
  const [factory, method, salt, raw] = createPolicy(wallet, owner, terms);
  assert.equal(factory, deployment.deployments.factory.address);
  assert.equal(method, 'create_policy');
  assert.equal(scValToNative(salt).length, 32);
  const policy = scValToNative(raw);
  assert.equal(policy.borrower, owner);
  assert.equal(policy.trigger_price, 1000000n);
  assert.equal(policy.max_payout, 20000000n);
  assert.equal(policy.market.pool, deployment.pool);
  const loan = openLoan(wallet, owner, 400000000n, 50000000n);
  assert.equal(loan[0], deployment.pool);
  assert.deepEqual(loan.slice(2, 5).map(arg => scValToNative(arg)), [owner, owner, owner]);
  assert.deepEqual(scValToNative(loan[5]), [
    { address: deployment.xlm, amount: 400000000n, request_type: 2 },
    { address: deployment.usdc, amount: 50000000n, request_type: 4 },
  ]);
});
