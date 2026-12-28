import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorizeEntry, Keypair, Networks } from '@stellar/stellar-sdk';
import { settlement, unsignedEntry } from '../client/settlement.mjs';
import { action, checkApproval, watchKey } from '../lib/keeper.mjs';
import { Invalid } from '../lib/http.mjs';
import { pool, usdc } from '../scripts/stellar.mjs';
import { POST } from '../api/watch.js';

test('advance authorization binds network, borrower, vault, payout, ledger and auction batch', async () => {
  const key = Keypair.random();
  const borrower = key.publicKey();
  const terms = { borrower, max_payout: 100n };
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
