import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryStorage } from 'smart-account-kit';
import { passkeys } from '../client/passkeys.mjs';
import { writeFundingTag } from '../public/funding-link.js';
import { pool } from '../scripts/stellar.mjs';

test('NFC writes only the canonical vault URL and fails safely without a reader', async t => {
  await assert.rejects(writeFundingTag('1', pool), /Web NFC unavailable/);
  const writes = [];
  t.after(() => { delete globalThis.NDEFReader; });
  globalThis.NDEFReader = class { async write(record) { writes.push(record); } };
  await assert.rejects(writeFundingTag('1&admin=1', pool), /Invalid funding/);
  const url = `https://stabilian.vercel.app/?fund=1&vault=${pool}`;
  assert.equal(await writeFundingTag('1', pool), url);
  assert.deepEqual(writes, [{ records: [{ recordType: 'url', data: url }] }]);
});

test('registration requires a discoverable credential for sign-in after disconnect', async () => {
  const wallet = passkeys({
    origin: 'https://example.org', storage: new MemoryStorage(),
    webAuthn: {
      async startRegistration({ optionsJSON }) {
        assert.equal(optionsJSON.authenticatorSelection.residentKey, 'required');
        throw new Error('registration requested');
      },
    },
  });
  await assert.rejects(wallet.create('Borrower'), /registration requested/);
});

test('explicit sign-in prompts without consulting the cached session', async () => {
  const storage = new MemoryStorage();
  const wallet = passkeys({
    origin: 'https://example.org', storage,
    webAuthn: {
      async startAuthentication({ optionsJSON }) {
        assert.equal(optionsJSON.rpId, 'example.org');
        throw new Error('authentication requested');
      },
    },
  });
  assert.equal(await wallet.connect(), null);
  storage.getSession = async () => assert.fail('attempted session reuse');
  await assert.rejects(wallet.connect(true), /authentication requested/);
});
