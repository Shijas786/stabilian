import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorizeEntry, Keypair, Networks } from '@stellar/stellar-sdk';
import { settlement, unsignedEntry } from '../client/settlement.mjs';
import { action, checkApproval, continuation, watchKey } from '../lib/keeper.mjs';
import { Invalid } from '../lib/http.mjs';
import { defaultMarket } from '../lib/markets.mjs';
import { pool, usdc } from '../scripts/stellar.mjs';
import { POST } from '../api/watch.js';

test('rotation keeps signed coverage, deduplicates retries and never renews the deadline', () => {
  const message = { vault: pool, approval: 'standard', auctionApproval: 'auction' };
  const meta = { deliveryCount: 24, messageId: 'id', expiresAt: new Date(500000) };
  assert.equal(continuation(message, { ...meta, deliveryCount: 23 }, 0), null);
  const next = continuation(message, meta, 100000);
  assert.deepEqual(next.message, { ...message, until: 500000 });
  assert.equal(next.options.retentionSeconds, 400);
  assert.equal(continuation(message, meta, 110000).options.idempotencyKey, next.options.idempotencyKey);
  meta.expiresAt = new Date(600000);
  assert.equal(continuation(next.message, meta, 300000).options.retentionSeconds, 200);
  assert.equal(continuation(next.message, meta, 381000), null);
});

test('health uses live eligibility through expiry only, then refunds even with expired auth', () => {
  const policy = { status: ['Active'], terms: { expires_at: 100n, expiry_grace_period: 10n, trigger_price: -11000000n } };
  const run = (health, closeTime, sequence = 19) => action(policy, { sequence, closeTime }, [health, 99n], 20);
  assert.equal(run(11000000n, 100), 'settle');
  assert.equal(run(11000001n, 100), 'wait');
  assert.equal(run(null, 100), 'wait');
  assert.equal(run(10000000n, 101), 'wait');
  assert.equal(run(null, 111, 21), 'expire');
});

test('authorization accepts six days with signing slack but rejects longer grants', async () => {
  const key = Keypair.random();
  const borrower = key.publicKey();
  const terms = { borrower, max_payout: 100n, market: {
    pool: defaultMarket.pool, collateral: defaultMarket.collateral, payout_asset: defaultMarket.debt,
    oracle_asset: defaultMarket.oracleAsset, oracle_guard: defaultMarket.guard,
  } };
  const expiration = 120 + 6 * 86400 + 120;
  const entry = unsignedEntry(borrower, settlement(pool, borrower, 100n), expiration);
  const encoded = (await authorizeEntry(entry, key, expiration, Networks.TESTNET)).toXdr('base64');
  assert.equal(await checkApproval(encoded, pool, terms, 120), expiration);
  await assert.rejects(checkApproval(encoded, pool, terms, 119), Invalid);
});

test('advance authorization binds network, borrower, vault, payout, ledger and auction batch', async () => {
  const key = Keypair.random();
  const borrower = key.publicKey();
  const terms = { borrower, max_payout: 100n, market: {
    pool: defaultMarket.pool, collateral: defaultMarket.collateral, payout_asset: defaultMarket.debt,
    oracle_asset: defaultMarket.oracleAsset, oracle_guard: defaultMarket.guard,
  } };
  const sign = async (auction, network = Networks.TESTNET) => {
    const entry = unsignedEntry(borrower, settlement(pool, borrower, 100n, auction), 130);
    return (await authorizeEntry(entry, key, 130, network)).toXdr('base64');
  };
  const signed = await sign(false);
  assert.equal(await checkApproval(signed, pool, terms, 120), 130);
  assert.equal(await checkApproval(await sign(true), pool, terms, 120, true), 130);
  for (const args of [
    [signed, usdc, terms, 120], [signed, pool, terms, 130],
    [signed, pool, { ...terms, max_payout: 101n }, 120],
    [signed, pool, { ...terms, borrower: usdc }, 120],
    [signed, pool, terms, 120, true], [await sign(true), pool, terms, 120],
    [await sign(false, Networks.PUBLIC), pool, terms, 120], ['!', pool, terms, 120],
  ]) await assert.rejects(checkApproval(...args), Invalid);
});

test('keeper respects the oracle, ledger expiration, grace window and terminal states', () => {
  const policy = { status: ['Active'], terms: { expires_at: 100n, expiry_grace_period: 10n, trigger_price: 20n } };
  const run = (quote, closeTime = 100, sequence = 19) => action(policy, { sequence, closeTime }, quote, 20);
  assert.equal(run(null), 'wait');
  assert.equal(run([21n, 99n]), 'wait');
  assert.equal(run([20n, 100n], 110), 'settle');
  assert.equal(run([19n, 101n], 110), 'wait');
  assert.equal(run([19n, 100n], 110, 20), 'wait');
  assert.equal(run(null, 111, 21), 'expire');
  policy.status = ['Triggered'];
  assert.equal(run(null, 111), 'closed');
});

test('adding auction coverage creates one distinct watch for the same vault', () => {
  const standard = { vault: pool, approval: 'repay' };
  const upgraded = { ...standard, auctionApproval: 'clear' };
  assert.notEqual(watchKey(standard), watchKey(upgraded));
  assert.equal(watchKey(upgraded), watchKey({ ...upgraded, auctionApproval: 'retry' }));
});

test('invalid watch requests cannot enqueue jobs', async () => {
  for (const body of ['null', '{}', 'x'.repeat(16001), JSON.stringify({ vault: pool, approval: '!' })]) {
    const result = await POST(new Request('https://example.org/api/watch', { method: 'POST', body }));
    assert.equal(result.status, 400);
  }
});
