import { createHash, createPrivateKey, createPublicKey, randomBytes, sign } from 'node:crypto';
import assert from 'node:assert/strict';
import { MemoryStorage } from 'smart-account-kit';
import { passkeys } from '../client/passkeys.mjs';
import { addr, balance, bytes, i128, invoke, market, pool, roles, struct, sym, u32, u64, unit,
  usdc, vec, view, write, xlm } from './stellar.mjs';
import deployment from '../deployment.json' with { type: 'json' };

// Software authenticator for disposable testnet accounts only. The browser client
// uses the platform authenticator; no private key is sent to the relay.
const origin = process.env.SHIELD_ORIGIN ?? 'https://stabilian.vercel.app';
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
  write('passkey-evidence.json', record);
  return tx.value;
}
save('deploy', { hash });
assert.equal(await wallet.connect(), address);
const owner = addr(address);
const source = addr(borrower.publicKey());
const seller = addr(provider.publicKey());
const request = (asset, kind, amount) =>
  struct({ address: addr(asset), request_type: u32(kind), amount: i128(amount) });
save('transfer', await invoke(borrower, xlm, 'transfer', source, owner, i128(50n * unit)));
save('open', await wallet.invoke(pool, 'submit', owner, owner, owner,
  vec(request(xlm, 2, 50n * unit), request(usdc, 4, 5n * unit))));
const now = Math.floor(Date.now() / 1000);
const price = await view(guard.address, 'price', sym('XLM'));
const vault = save('create', await wallet.invoke(factory.address, 'create_policy', bytes(randomBytes(32)),
  struct({ borrower: owner, market: market(guard.address), premium: i128(unit), max_payout: i128(5n * unit),
    trigger_price: i128(price * 105n / 100n), funding_deadline: u64(now + 300), expires_at: u64(now + 600),
    expiry_grace_period: u64(60) })));
record.vault = vault;
save('deposit', await wallet.invoke(vault, 'deposit_premium'));
save('fund', await invoke(provider, vault, 'fund', seller));
const index = (await view(pool, 'get_reserve', addr(usdc))).config.index;
const debt = async () => (await view(pool, 'get_positions', owner)).liabilities[index] ?? 0n;
record.before = await debt();
save('settle', await wallet.invoke(vault, 'settle'));
record.after = await debt();
assert.ok(record.after < record.before);
assert.equal(await balance(vault), 0n);
write('passkey-evidence.json', record);
