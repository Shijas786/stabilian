import assert from 'node:assert/strict';
import test from 'node:test';
import { scValToNative } from '@stellar/stellar-sdk';
import {
  amount, balanceAmount, collateralMarket, healthIssue, healthTriggerReason, marketMismatch, number, phase,
  policyTerms, repaymentLimit, totals, visiblePolicies,
} from '../client/portfolio.mjs';
import { createPolicy, openLoan } from '../client/position.mjs';
import deployment from '../deployment.json' with { type: 'json' };
import { nextStep } from '../client/guide.mjs';
import { providerMessage } from '../lib/alerts.mjs';
import { healthReading } from '../lib/risk.mjs';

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

test('guide follows the connected borrower and requires a fresh worker report for completion', () => {
  const ctx = { position: { timestamp: 20, usdcDebt: '0' }, rows: [], funds: { stocked: true, lumens: '0' } };
  assert.equal(nextStep(ctx)[0], 0);
  ctx.signer = 'owner';
  assert.equal(nextStep(ctx)[0], 1);
  ctx.funds.claimed = true;
  assert.equal(nextStep(ctx)[0], 2);
  ctx.position.usdcDebt = '1';
  assert.equal(nextStep(ctx)[0], 3);
  for (const [i, state] of ['AwaitingPremium', 'AwaitingFunding', 'Active'].entries()) {
    ctx.rows = [vault(state)];
    assert.equal(nextStep(ctx)[0], i + 4);
  }
  const data = { now: 100, report: { code: 'watching', attempt: 90 } };
  const reports = new Map([[ctx.rows[0], { data }]]);
  assert.equal(nextStep(ctx, reports)[0], 7);
  data.now = 300;
  assert.equal(nextStep(ctx, reports)[0], 6);
  ctx.signer = 'other';
  assert.equal(nextStep(ctx, reports)[0], 3);
});

test('provider worker copy keeps the no-report message available', () => {
  const message = 'No worker check recorded. Manage this loan manually.';
  assert.equal(providerMessage(undefined, message), message);
});

test('the guide offers repayment review through the last second of price grace only', () => {
  const row = vault('Active');
  const ctx = { signer: 'owner', funds: {}, position: { ...position, timestamp: 110 }, rows: [row] };
  row.state.terms.trigger_price = '-11000000';
  assert.equal(nextStep(ctx)[3], 'requestPolicy');
  row.state.terms.trigger_price = '1000000';
  assert.deepEqual(nextStep(ctx).slice(3), ['inspect', row]);
  ctx.position.timestamp++;
  assert.equal(nextStep(ctx)[3], 'requestPolicy');
});

test('a position with collateral for another market is directed to its matching market', () => {
  const wethMarket = deployment.markets.find(m => m.id === 'testnet-weth');
  const weth = {
    marketId: 'testnet-weth', pool: wethMarket.pool,
    debtBalance: '390000000', collateralBalance: '0',
    collateralSymbol: 'wETH', debtSymbol: 'USDC',
    reserves: [
      { asset: deployment.markets[0].collateral, supplied: 1000n * 10000000n, borrowed: 0n,
        b: 1000n * 10000000n, d: 0n },
      { asset: deployment.markets[0].debt, supplied: 0n, borrowed: 390000000n,
        b: 0n, d: 390000000n },
    ],
  };
  assert.equal(marketMismatch(weth), true);
  assert.equal(collateralMarket(weth).id, 'testnet-xlm');
  assert.equal(collateralMarket(weth).pool, wethMarket.pool);
  assert.notEqual(collateralMarket(weth).id, 'stabilian-xlm');
  assert.equal(collateralMarket(weth, deployment.markets.find(m => m.id === 'stabilian-xlm')), null);
  const step = nextStep({
    signer: 'owner', funds: { canClaim: false, collateral: '0' },
    position: weth, rows: [],
  });
  assert.equal(step[2], 'Switch to XLM loans · Blend TestnetV2 pool');
  assert.equal(step[3], 'switchMarket');
});

test('mixed collateral stays in the market while health triggers require a single collateral/debt pair', () => {
  const weth = deployment.markets.find(m => m.id === 'testnet-weth');
  const mixed = {
    marketId: weth.id, timestamp: Math.floor(Date.now() / 1000), market: { price: '1100000' },
    debtBalance: '50000000', collateralBalance: '10000000', healthFactor: '15000000', decimals: 7,
    reserves: [
      { asset: weth.collateral, supplied: 10000000n, borrowed: 0n, b: 10000000n, d: 0n },
      { asset: deployment.markets[0].collateral, supplied: 20000000n, borrowed: 0n, b: 20000000n, d: 0n },
      { asset: weth.debt, supplied: 0n, borrowed: 50000000n, b: 0n, d: 50000000n },
    ],
  };
  const reason = 'Health triggers need wETH as the only collateral and USDC as the only debt.';
  assert.equal(marketMismatch(mixed), false);
  assert.equal(healthTriggerReason(mixed), reason);
  assert.throws(() => policyTerms({ ...input, health: true, trigger: '1.1' }, mixed, '1000000'), { message: reason });
  assert.doesNotThrow(() => policyTerms({ ...input, trigger: '0.1' }, mixed, '1000000'));
});

test('a market without a faucet sends the first-loan guide to Blend’s faucet', () => {
  const step = nextStep({
    signer: 'owner', funds: { canClaim: false, claimed: false, collateral: '0' },
    position: {
      marketId: 'testnet-weth', collateralSymbol: 'wETH', debtSymbol: 'USDC',
      debtBalance: '0', collateralBalance: '0',
    },
    rows: [],
  });
  assert.equal(step[2], "Get testnet wETH from Blend's faucet ↗");
  assert.equal(step[3], 'blendFaucet');
});

test('amounts round trip without losing the smallest unit', () => {
  for (const value of ['0.0000001', '12345678901.0000001', '0.1']) {
    assert.equal(number(amount(value)).replaceAll(',', ''), value);
  }
  for (const bad of ['0', '1e2', '-1', '0.00000001', '1,000']) assert.throws(() => amount(bad));
});

test('balance formatting keeps large values concise and small values significant', () => {
  assert.equal(balanceAmount(48995300000n), '4,899.53');
  assert.equal(balanceAmount(42000n), '0.0042');
  assert.equal(balanceAmount(1234567n), '0.1235');
  assert.equal(balanceAmount(0n), '0');
});

test('All policies hides closed unfunded requests while Including cancelled keeps them', () => {
  const cancelled = vault('Cancelled');
  const refundable = vault('AwaitingFunding');
  const lapsed = vault('AwaitingPremium');
  const funded = vault('Active');
  funded.state.funded_at = '80';
  const rows = [cancelled, refundable, lapsed, funded];
  assert.deepEqual(visiblePolicies(rows, 'all', 'owner', false, 100), [funded]);
  assert.deepEqual(visiblePolicies(rows, 'cancelled', 'owner', false, 100), rows);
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
  // Providers get half the term to fund, capped at 24 hours.
  assert.equal(long.deadline, position.timestamp + 86400);
});

test('only fully backed active policies count toward borrower coverage', () => {
  const rows = [vault('Active'), vault('Active', '199'), vault('Expired')];
  assert.equal(totals(rows, 'owner', false, 100).covered, 200n);
  assert.equal(totals(rows, 'owner', false, 101).covered, 0n);
  assert.equal(totals(rows, 'seller', true, 101).locked, 400n);
  assert.equal(totals(rows, 'seller', true, 101).premium, 9n);
  assert.equal(totals(rows, 'other', true, 101).premium, 0n);
});

test('mixed collateral pauses funded health coverage but leaves price coverage active', () => {
  const market = deployment.markets.find(m => m.id === 'testnet-weth');
  const health = vault('Active');
  health.state.terms.trigger_price = '-11000000';
  health.market = market;
  health.riskStatus = 'eligible';
  const price = vault('Active');
  price.state.terms.trigger_price = '1000000';
  price.market = market;
  const position = { reserves: [
    { asset: market.collateral, b: 10000000n, d: 0n },
    { asset: deployment.markets[0].collateral, b: 20000000n, d: 0n },
    { asset: market.debt, b: 0n, d: 50000000n },
  ] };
  const summary = totals([health, price], 'owner', false, 100, position);
  assert.deepEqual(summary.active, [price]);
  assert.deepEqual(summary.paused, [health]);
  assert.equal(summary.covered, 200n);
});

test('only verified health cover counts, even when all shares belong to the same pair', async () => {
  const market = deployment.markets[0];
  const position = { reserves: [
    { asset: market.collateral, b: 400000000n, d: 0n },
    { asset: market.debt, b: 0n, d: 81000000n },
  ] };
  const row = vault('Active', '50000000');
  row.market = market;
  row.state.terms.trigger_price = '-11000000';
  row.state.terms.max_payout = row.locked;
  const summary = () => totals([row], 'owner', false, 100, position);
  assert.equal(summary().covered, 0n);
  for (const [error, code] of [['HostError: Error(Contract, #14)', 'exposureChanged'],
    ['Error(Contract, #10)', 'invalidPosition'], ['Error(Contract, #13)', 'invalidQuote'],
    ['RPC offline', 'unavailable']]) {
    const result = await healthReading('vault', async () => { throw Error(error); });
    assert.equal(result.code, code);
    row.riskStatus = result.code;
    assert.equal(summary().covered, 0n);
    assert.deepEqual(summary().paused, [row]);
    assert.equal(totals([row], 'seller', true, 100).locked, 50000000n);
    if (code === 'exposureChanged') assert.match(healthIssue(row, position), /Paused: restore your collateral or debt/);
  }
  const valid = await healthReading('vault', async (address, method) => {
    assert.deepEqual([address, method], ['vault', 'risk']);
    return { health: 11990000n, timestamp: 100n };
  });
  assert.deepEqual(valid.quote, [11990000n, 100n]);
  row.riskStatus = valid.code;
  assert.equal(summary().covered, 50000000n);
  assert.equal((await healthReading('vault', async () => ({ health: null }))).code, 'ineligible');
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
