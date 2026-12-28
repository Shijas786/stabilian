import assert from 'node:assert/strict';
import test from 'node:test';
import { observe, signal } from '../lib/alerts.mjs';
import { waitingReason } from '../lib/keeper.mjs';
import { GET } from '../api/monitor.js';
import { POST } from '../api/telegram.js';
import { command, notify, webhookSecret, botName } from '../lib/telegram.mjs';
import { update } from '../lib/monitor.mjs';
import { BlobPreconditionFailedError } from '@vercel/blob';
import { pool } from '../scripts/stellar.mjs';

test('warns within five percent for either trigger, separately from skipped checks', () => {
  const reason = (trigger_price, price, sequence = 1, closeTime = 99) =>
    waitingReason({ trigger_price, expires_at: 100n }, { sequence, closeTime }, [price, 99n], 10);
  assert.equal(reason(100n, 105n), 'near');
  assert.equal(reason(-100n, 105n), 'near');
  assert.equal(reason(-100n, 106n), 'watching');
  assert.equal(reason(-100n, null), 'ineligible');
  assert.equal(reason(100n, 105n, 10), 'lapsed');
  assert.equal(reason(-100n, 105n, 1, 101), 'grace');
});

test('last successful check survives outages and only state transitions enter history', () => {
  let report = observe(null, { code: 'watching' }, 10);
  report = observe(report, { code: 'watching' }, 40);
  assert.equal(report.events.length, 1);
  assert.match(signal(report, 170), /manually/);
  report = observe(report, { code: 'unavailable' }, 180);
  assert.equal(report.checked, 40);
  assert.equal(report.attempt, 180);
  assert.equal(observe(report, { code: 'watching' }, 179), report);
  report = observe(report, { code: 'failed' }, 210);
  assert.match(signal(report, 210), /submission failed/);
  report = observe(report, { code: 'paid', closed: true, hash: 'receipt' }, 230);
  assert.equal(report.events[0].hash, 'receipt');
  assert.equal(observe(report, { code: 'failed' }, 240), report);
  assert.match(signal(report, 500), /repaid Blend/);
});

test('monitor rejects non-vault paths before storage access', async () => {
  for (const query of ['', '?vault=../private']) {
    assert.equal((await GET(new Request(`https://example.org/${query}`))).status, 400);
  }
});

test('conditional writes reapply changes on a fresh snapshot after a concurrent subscription', async () => {
  let attempts = 0;
  const load = () => ({ data: { chats: attempts ? [42] : [] }, etag: `v${attempts}` });
  const save = (path, body, opts) => {
    assert.equal(opts.access, 'private');
    assert.equal(opts.ifMatch, `v${attempts}`);
    if (!attempts++) throw new BlobPreconditionFailedError();
    assert.deepEqual(JSON.parse(body).chats, [42]);
  };
  await update(pool, data => ({ ...data, report: {} }), load, save);
  assert.equal(attempts, 2);
});

test('webhook requires both configuration and matching Telegram header', async () => {
  const post = token => POST(new Request('https://example.org/', {
    method: 'POST', headers: { 'x-telegram-bot-api-secret-token': token }, body: '{}',
  }));
  delete process.env.TELEGRAM_BOT_TOKEN;
  assert.equal(botName(), null);
  assert.equal((await post('')).status, 403);
  process.env.TELEGRAM_BOT_TOKEN = 'test-only';
  process.env.TELEGRAM_USERNAME = 'ExampleBot';
  assert.equal((await post('x'.repeat(64))).status, 403);
  assert.equal((await post(webhookSecret())).status, 204);
});

test('only private chat owners can subscribe themselves and stop their own alerts', async () => {
  let stored = { index: '1', report: observe(null, { code: 'near' }, Math.floor(Date.now()/1000)) };
  let last;
  const run = (text, id, type = 'private', sender = id) => command({
    message: { text, chat: { id, type }, from: { id: sender } },
  }, (_, change) => { stored = change(stored) ?? stored; }, (_, text) => { last = text; }, () => true);
  await run(`/start ${pool}`, 1, 'group');
  await run(`/start ${pool}`, 1, 'private', 2);
  assert.equal(last, undefined);
  await run('/start invalid', 1);
  assert.equal(stored.chats, undefined);
  await run(`/start ${pool}`, 1);
  await run(`/start ${pool}`, 1);
  assert.match(last, /Within 5%/);
  assert.ok(last.includes(`/stop ${pool}`));
  await run(`/start ${pool}`, 2);
  assert.deepEqual(stored.chats, [1, 2]);
  await run(`/stop ${pool}`, 1);
  assert.deepEqual(stored.chats, [2]);
});

test('bot commands accept the username suffix and bare stop clears every vault', async () => {
  let stored = { index: '1', report: observe(null, { code: 'near' }, Math.floor(Date.now()/1000)), chats: [1] };
  let last;
  const vaultB = 'CBSXYYK32CRQJIRX5DT5MXKXQJABJDEDG5LDKPPLMFWWMN3GQHKHLHODDZ';
  const writes = [];
  const scan = async function* () {
    yield { pathname: `watches/${pool}.json` };
    yield { pathname: `watches/${vaultB}.json` };
  };
  const run = (text, id) => command({
    message: { text, chat: { id, type: 'private' }, from: { id } },
  }, async (key, change) => { writes.push(key); stored = change(stored) ?? stored; },
     (_, text) => { last = text; }, () => true, scan);
  await run(`/start@StabilianWatchBot ${pool}`, 1);
  assert.match(last, /Alerts on|Within 5%/);
  await run('/stop', 1);
  assert.equal(writes.length, 2);
  assert.match(last, /Alerts off/);
});

test('alerts stay under the Telegram broadcast rate and reach every subscriber', async () => {
  const saved = { ...process.env };
  Object.assign(process.env, { TELEGRAM_BOT_TOKEN: 'test', TELEGRAM_USERNAME: 'StabilianTestBot' });
  try {
    const sent = [];
    const started = Date.now();
    const deliver = async id => { sent.push([id, Date.now() - started]); if (id === 3) throw Error('blocked'); };
    const recipients = Array.from({ length: 60 }, (_, i) => i + 1);
    await notify(pool, { report: { code: 'near', events: [] }, recipients }, deliver, 40);
    assert.deepEqual(sent.map(([id]) => id), recipients);
    assert.ok(sent[25][1] - sent[24][1] >= 35 && sent[50][1] - sent[49][1] >= 35);
  } finally {
    process.env = saved;
  }
});
