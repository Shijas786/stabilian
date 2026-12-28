import { createHash, createPrivateKey, createPublicKey, randomBytes, sign } from 'node:crypto';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import { MemoryStorage } from 'smart-account-kit';
import { passkeys } from '../client/passkeys.mjs';
import { rebalance } from '../client/position.mjs';
import { addr, balance, bytes, i128, invoke, market, pool, roles, server, struct, sym, u32, u64, unit,
  usdc, vec, view, write, xlm, nearTrigger, untilTriggered } from './stellar.mjs';
import deployment from '../deployment.json' with { type: 'json' };

// Software authenticator for disposable testnet accounts only. The browser client
// uses the platform authenticator; no private key is sent to the relay.
const origin = process.env.SHIELD_ORIGIN ?? 'https://stabilian.vercel.app';
const offline = process.argv.includes('--offline');
const extended = offline && process.argv.includes('--extended');
const output = extended ? 'extended-passkey-evidence.json' : offline ? 'offline-passkey-evidence.json' : 'passkey-evidence.json';
const key = createPrivateKey({ key: Buffer.from(process.env.STABILIAN_PASSKEY_TEST, 'base64'),
  type: 'pkcs8', format: 'der' });
const pub = createPublicKey(key).export({ type: 'spki', format: 'der' });
const sha = value => createHash('sha256').update(value).digest();
const encode = value => value.toString('base64url');
const id = encode(randomBytes(32));
const webAuthn = {
  async startRegistration() {
    return { id, response: { publicKey: encode(pub) } };
  },
  async startAuthentication({ optionsJSON: { challenge, rpId } }) {
    assert.equal(rpId, new URL(origin).hostname);
    const json = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false }));
    const data = Buffer.concat([sha(rpId), Buffer.from([5, 0, 0, 0, 0])]);
    const signature = sign('sha256', Buffer.concat([data, sha(json)]), key);
    return { id, response: { signature: encode(signature), authenticatorData: encode(data),
      clientDataJSON: encode(json) } };
  },
};
const wallet = passkeys({ origin, storage: new MemoryStorage(), webAuthn });
const { borrower, provider } = roles();
const { factory, guard } = deployment.deployments;
const { address, hash } = await wallet.create('Testnet borrower');
const record = { address, factory: factory.address, transactions: { deploy: hash } };
function save(label, tx) {
  console.log(label, tx.hash);
  record.transactions[label] = tx.hash;
  write(output, record);
  return tx.value;
}
save('deploy', { hash });
assert.equal(await wallet.connect(), address);
const owner = addr(address);
const source = addr(borrower.publicKey());
const seller = addr(provider.publicKey());
const request = (asset, kind, amount) =>
  struct({ address: addr(asset), request_type: u32(kind), amount: i128(amount) });
save('transfer', await invoke(borrower, xlm, 'transfer', source, owner, i128((offline ? 51n : 50n) * unit)));
save('open', await wallet.invoke(pool, 'submit', owner, owner, owner,
  vec(request(xlm, 2, 50n * unit), request(usdc, 4, 5n * unit))));
if (offline) save('topUp', await rebalance(wallet, address, 'addXlm', unit));
const now = Number((await server.getLatestLedger()).closeTime);
const duration = extended ? 6 * 86400 - 60 : 3600;
const trigger = await nearTrigger(guard.address);
const vault = save('create', await wallet.invoke(factory.address, 'create_policy', bytes(randomBytes(32)),
  struct({ borrower: owner, market: market(guard.address), premium: i128(unit), max_payout: i128(5n * unit),
    trigger_price: i128(trigger), funding_deadline: u64(now + 300), expires_at: u64(now + duration),
    expiry_grace_period: u64(60) })));
record.vault = vault;
save('deposit', await wallet.invoke(vault, 'deposit_premium'));
let approval;
if (offline) {
  record.index = String(await view(factory.address, 'policy_count'));
  assert.equal(await view(factory.address, 'policy_at', u64(record.index)), vault);
  record.approvedAt = (await server.getLatestLedger()).sequence;
  record.expiration = record.approvedAt + duration + 120;
  approval = await wallet.approveSettlement(vault, 5n * unit, record.expiration);
  await wallet.disconnect();
}
save('fund', await invoke(provider, vault, 'fund', seller));
const index = (await view(pool, 'get_reserve', addr(usdc))).config.index;
const debt = async () => (await view(pool, 'get_positions', owner)).liabilities[index] ?? 0n;
record.before = await debt();
if (offline) {
  const response = await fetch(new URL('/api/watch', origin), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ index: record.index, vault, approval }),
  });
  if (!response.ok) throw new Error(`Enrollment failed: ${response.status} ${await response.text()}`);
  for (let i = 0; i < 720; i++) {
    const { events } = await server.getEvents({ startLedger: record.approvedAt,
      filters: [{ type: 'contract', contractIds: [vault] }], limit: 10 });
    const event = events.find(e => e.topic[0].sym.toString() === 'policy_triggered');
    if (event) {
      const receipt = await server.getTransaction(event.txHash);
      assert.equal(receipt.status, 'SUCCESS');
      const tx = TransactionBuilder.fromXDR(receipt.envelopeXdr.toXdr('base64'), Networks.TESTNET);
      assert.equal((tx.innerTransaction ?? tx).operations[0].auth[0].toXdr('base64'), approval);
      save('settle', { hash: event.txHash });
      break;
    }
    await delay(5000);
  }
  assert.ok(record.transactions.settle, 'Keeper did not settle');
} else {
  // The feed can tick back up before inclusion, so try again on the next crossing.
  for (let attempt = 0; !record.transactions.settle; attempt++) {
    await untilTriggered(guard.address, trigger);
    try {
      save('settle', await wallet.invoke(vault, 'settle'));
    } catch (error) {
      if (attempt >= 5) throw error;
      await delay(15000);
    }
  }
}
record.after = await debt();
assert.ok(record.after < record.before);
assert.equal(await balance(vault), 0n);
write(output, record);
