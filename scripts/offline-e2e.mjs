import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Networks, TransactionBuilder, authorizeEntry } from '@stellar/stellar-sdk';
import { settlement, unsignedEntry } from '../client/settlement.mjs';
import { fundingArgs } from '../client/offer.mjs';
import deployment from '../deployment.json' with { type: 'json' };
import {
  addr, balance, bytes, i128, invoke, market, pool, roles, server, struct, sym,
  u64, unit, usdc, view, write, nearTrigger,
} from './stellar.mjs';

const { borrower, provider } = roles();
const owner = borrower.publicKey();
const { guard, factory } = deployment.deployments;
const index = (await view(pool, 'get_reserve', addr(usdc))).config.index;
const shares = async () => (await view(pool, 'get_positions', addr(owner))).liabilities[index] ?? 0n;
const record = { owner, provider: provider.publicKey(), pool };
const health = process.argv.includes('--health');
const save = () => write(health ? 'health-evidence.json' : 'offline-evidence.json', record);
const watch = new URL('/api/watch', process.env.SHIELD_ORIGIN ?? 'https://stabilian.vercel.app');

async function create(label, trigger, duration) {
  const now = Number((await server.getLatestLedger()).closeTime);
  const terms = struct({
    borrower: addr(owner), market: market(guard.address), premium: i128(unit / 10n),
    max_payout: i128(unit), trigger_price: i128(trigger), funding_deadline: u64(now + 90),
    expires_at: u64(now + duration), expiry_grace_period: u64(10),
  });
  const create = await invoke(borrower, factory.address, 'create_policy', bytes(randomBytes(32)), terms);
  const vault = create.value;
  const row = record[label] = { vault, trigger, create, expiresAt: now + duration };
  row.index = String(await view(factory.address, 'policy_count'));
  assert.equal(await view(factory.address, 'policy_at', u64(row.index)), vault);
  row.deposit = await invoke(borrower, vault, 'deposit_premium');
  row.approvedAt = (await server.getLatestLedger()).sequence;
  row.expiration = row.approvedAt + duration + 60;
  const root = settlement(vault, owner, unit);
  const signed = await authorizeEntry(unsignedEntry(owner, root, row.expiration),
    borrower, row.expiration, Networks.TESTNET);
  save();
  // No further borrower interaction. A different account funds the vault.
  if (health) {
    const url = new URL('/api/funding', watch);
    url.search = new URLSearchParams({ index: row.index, vault, provider: record.provider });
    const quote = await (await fetch(url)).json();
    assert.equal(quote.canFund, true);
    assert.equal(quote.terms.trigger_price, String(trigger));
    row.plan = quote.plan;
  }
  row.fund = await invoke(provider, vault, ...fundingArgs(record.provider, trigger, row.plan?.minimum));
  assert.ok(row.approvedAt < row.fund.ledger);
  row.locked = await balance(vault);
  row.before = await shares();
  row.providerBefore = await balance(provider.publicKey());
  save();
  const response = await fetch(watch, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ index: row.index, vault, approval: signed.toXdr('base64') }),
  });
  if (!response.ok) throw new Error(`Watch enrollment: ${response.status} ${await response.text()}`);
  console.log('Watching', vault);
  return { row, signed };
}

async function confirm({ row, signed }, expected) {
  const { vault } = row;
  for (let i = 0; i < 720; i++) {
    const policy = await view(vault, 'get');
    if (policy.status[0] === 'Active') {
      await delay(5000);
      continue;
    }
    assert.equal(policy.status[0], expected);
    const { events } = await server.getEvents({
      startLedger: row.fund.ledger, filters: [{ type: 'contract', contractIds: [vault] }], limit: 10,
    });
    const topic = expected === 'Triggered' ? 'policy_triggered' : 'policy_expired';
    const event = events.find(e => e.topic[0].sym.toString() === topic);
    if (!event) continue;
    const receipt = await server.getTransaction(event.txHash);
    assert.equal(receipt.status, 'SUCCESS');
    const tx = TransactionBuilder.fromXDR(receipt.envelopeXdr.toXdr('base64'), Networks.TESTNET);
    const inner = tx.innerTransaction ?? tx;
    assert.notEqual(inner.source, owner);
    row.result = { hash: event.txHash, ledger: receipt.ledger, source: inner.source,
      status: expected, price: policy.settlement_price, repaid: policy.repaid };
    row.after = await shares();
    row.providerAfter = await balance(provider.publicKey());
    row.remaining = await balance(vault);
    assert.equal(row.remaining, 0n);
    if (expected === 'Triggered') {
      assert.equal(inner.operations[0].auth[0].toXdr('hex'), signed.toXdr('hex'));
      assert.equal(policy.repaid, unit);
      assert.ok(row.after < row.before);
    } else {
      assert.equal(row.after, row.before);
      assert.equal(row.providerAfter - row.providerBefore, unit);
    }
    save();
    console.log(expected, event.txHash);
    return;
  }
  throw new Error(`No ${expected} receipt for ${vault}`);
}

if (health) {
  await confirm(await create('refund', -11000000n, 120), 'Expired');
} else {
  record.price = await view(guard.address, 'price', sym('XLM'));
  // The worker repays when the live feed next ticks under the trigger.
  await confirm(await create('repayment', await nearTrigger(guard.address), 3600), 'Triggered');
  await confirm(await create('refund', record.price / 2n, 120), 'Expired');
}
