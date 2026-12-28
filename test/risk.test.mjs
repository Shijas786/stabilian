import { test } from 'node:test';
import assert from 'node:assert/strict';
import { portfolio, protectionPlan, snapshotPlan } from '../lib/plan.mjs';
import { unit, xlm, usdc } from '../scripts/stellar.mjs';
import { fundingQuote } from '../api/funding.js';
import { rebalance } from '../client/position.mjs';
import { scValToNative } from '@stellar/stellar-sdk';

const row = (asset, b, d, price = unit) => ({
  reserve: { asset, scalar: unit, config: { c_factor: 9000000, l_factor: 9500000 },
    data: { b_rate: 1000000000001n, d_rate: 1000000000001n } },
  quote: { price, timestamp: 100n }, b, d,
});
const risk = (...rows) => portfolio(rows, 7, 100n);
const loan = row(usdc, 0n, 20n * unit);
const collateral = row(xlm, 100n * unit, 0n, 4200000n);

test('rounds debt up, collateral down, and finds the first safe XLM tick', () => {
  const snapshot = risk(collateral, loan);
  assert.equal(snapshot.usdcDebt, 20n * unit + 1n);
  assert.equal(snapshot.xlmCollateral, 100n * unit);
  assert.equal(snapshot.collateral, 378000000n);
  const at = price => risk(row(xlm, 100n * unit, 0n, price), loan);
  assert.equal(at(snapshot.xlmThreshold).liquidatable, false);
  assert.equal(at(snapshot.xlmThreshold - 1n).liquidatable, true);
});

test('handles no debt, other collateral and XLM liabilities', () => {
  assert.equal(risk().healthFactor, null);
  assert.equal(risk(collateral).xlmThreshold, null);
  assert.equal(risk(collateral, row(usdc, 100n * unit, unit)).xlmThreshold, 0n);
  assert.equal(risk(row(xlm, unit, unit)).xlmThreshold, null);
});

test('rejects stale, future or nonpositive Blend quotes', () => {
  for (const now of [86501n, 99n]) assert.throws(() => portfolio([loan], 7, now));
  assert.throws(() => risk(row(usdc, 0n, unit, 0n)));
});

test('finds the minimum repayment at a stressed Blend price without changing actual debt', () => {
  const plan = payout => protectionPlan([collateral, loan], 7, 100n,
    { targetBps: 15000n, dropBps: 5000n, payout });
  const quote = plan(0n);
  assert.equal(quote.stressedBlendPrice, 2100000n);
  assert.ok(quote.addXlm > 0n);
  assert.equal(plan(quote.repayUsdc - 1n).meetsTarget, false);
  assert.equal(plan(quote.repayUsdc).meetsTarget, true);
  assert.equal(plan(100n * unit).remainingUsdcDebt, 0n);
  assert.equal(collateral.quote.price, 4200000n);
});

test('does not recommend USDC repayment when other debts alone exceed the target', () => {
  const settings = { targetBps: 15000n, dropBps: 0n, payout: unit };
  const plan = rows => protectionPlan(rows, 7, 100n, settings);
  assert.equal(plan([loan]), null);
  assert.equal(plan([collateral, loan]).addXlm, 0n);
  assert.equal(plan([collateral, loan, row('other', 0n, 100n * unit)]).repayUsdc, null);
});

test('slider matches the live planner across drops, other reserves and share rounding', () => {
  for (const rows of [[collateral, loan], [collateral, loan, row('other', unit, unit)], [collateral], []]) {
    const data = JSON.stringify({ ...risk(...rows), timestamp: 100 },
      (_, v) => typeof v === 'bigint' ? String(v) : v);
    const snapshot = JSON.parse(data);
    for (const dropBps of [0n, 4500n, 9000n, 9900n, 0n]) {
      const options = { dropBps, targetBps: 15000n, payout: 2n * unit };
      assert.deepEqual(snapshotPlan(snapshot, options), protectionPlan(rows, 7, 100n, options));
    }
    assert.equal(JSON.stringify(snapshot), data);
  }
});

test('offers only direct self-repayment or collateral top-up', () => {
  const wallet = { invoke: (...args) => args };
  const [, fn, from, spender, to, requests] = rebalance(wallet, xlm, 'addXlm', '7');
  assert.equal(fn, 'submit');
  for (const address of [from, spender, to]) assert.equal(scValToNative(address), xlm);
  assert.deepEqual(scValToNative(requests), [{ address: xlm, amount: 7n, request_type: 2 }]);
  assert.deepEqual(scValToNative(rebalance(wallet, xlm, 'repayUsdc', '5').at(-1)),
    [{ address: usdc, amount: 5n, request_type: 5 }]);
  assert.throws(() => rebalance(wallet, xlm, 'borrow', '7'));
});

test('provider exposure rounds up, flags immediate payout and excludes ineligible providers', async () => {
  const policy = { status: ['AwaitingFunding'], terms: { max_payout: 10n, premium: 1n,
    funding_deadline: 42n, trigger_price: 5n, borrower: 'A' } };
  const quote = await fundingQuote(policy, 40n, 5n, 'B', 30n);
  assert.equal(quote.maximumLoss, 9n);
  assert.equal(quote.utilizationBps, 3334n);
  assert.equal(quote.premiumBps, 1000n);
  assert.equal(quote.triggered, true);
  assert.equal(quote.canFund, false);
  const valid = await fundingQuote(policy, 40n, 6n, 'B', 30n, async () => null);
  assert.equal(valid.canFund, true);
  const repaid = await fundingQuote(policy, 40n, 6n, 'B', 30n, async () => { throw new Error('InvalidPosition'); });
  assert.equal(repaid.canFund, false);
  for (const args of [[43n, 6n, 'B', 30n], [40n, null, 'B', 30n],
    [40n, 6n, 'B', 9n], [40n, 6n, 'A', 30n]]) {
    assert.equal((await fundingQuote(policy, ...args)).canFund, false);
  }
});
