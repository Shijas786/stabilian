import { test } from 'node:test';
import assert from 'node:assert/strict';
import { portfolio } from '../lib/risk.mjs';
import { unit, xlm, usdc } from '../scripts/stellar.mjs';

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
