import {
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { writeFileSync } from 'node:fs';

export const server = new rpc.Server('https://soroban-testnet.stellar.org');
export const pool = 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF';
export const usdc = 'CAQCFVLOBK5GIULPNZRGATJJMIZL5BSP7X5YJVMGCPTUEPFM4AVSRCJU';
export const xlm = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
export const reflector = 'CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63';
export const chainlink = 'CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4';
export const feedId = '017be2f55a000332000000000000000000000000000000000000000000000000';
export const unit = 10_000_000n;
export const addr = (v) => new Address(v).toScVal();
export const u32 = (v) => nativeToScVal(Number(v), { type: 'u32' });
export const u64 = (v) => nativeToScVal(BigInt(v), { type: 'u64' });
export const i128 = (v) => nativeToScVal(BigInt(v), { type: 'i128' });
export const sym = (v) => xdr.ScVal.scvSymbol(v);
export const bytes = (v) => xdr.ScVal.scvBytes(Buffer.from(v));
export const vec = (...values) => xdr.ScVal.scvVec(values);
export const struct = (fields) =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k] })),
  );
export const market = (guard) =>
  struct({
    collateral: addr(xlm),
    payout_asset: addr(usdc),
    pool: addr(pool),
    oracle_asset: sym('XLM'),
    oracle_guard: addr(guard),
  });
export const write = (path, data) =>
  writeFileSync(path, JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? String(v) : v), 2) + '\n');

export function roles() {
  const secrets = JSON.parse(process.env.SHIELD_TESTNET_ROLES || '{}');
  return Object.fromEntries(
    ['admin', 'borrower', 'provider'].map((role) => {
      if (!secrets[role]) throw new Error(`SHIELD_TESTNET_ROLES needs ${role}`);
      return [role, Keypair.fromSecret(secrets[role])];
    }),
  );
}

function transaction(source, op) {
  // Allow up to 0.001 testnet XLM for inclusion during surge pricing, before resource fees.
  return new TransactionBuilder(source, { fee: '10000', networkPassphrase: Networks.TESTNET })
    .addOperation(op)
    .setTimeout(90)
    .build();
}

export async function broadcast(tx) {
  const sent = await server.sendTransaction(tx);
  if (!['PENDING', 'DUPLICATE'].includes(sent.status))
    throw new Error(`${sent.status}: ${sent.errorResult?.toXDR('base64')}`);
  const done = await server.pollTransaction(sent.hash, { attempts: 40 });
  if (done.status !== 'SUCCESS') throw new Error(`${sent.hash}: ${done.status}`);
  return { hash: sent.hash, ledger: done.ledger, value: done.returnValue && scValToNative(done.returnValue) };
}

export async function send(signer, op) {
  const tx = transaction(await server.getAccount(signer.publicKey()), op);
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  const ready = rpc.assembleTransaction(tx, sim).build();
  ready.sign(signer);
  const receipt = await broadcast(ready);
  console.log(receipt.hash);
  return receipt;
}

export const invoke = (signer, id, method, ...args) => send(signer, new Contract(id).call(method, ...args));

export async function view(id, method, ...args) {
  const source = new Account('GCABLEJ34ZMZQ7TQEV5KY6UFRINOAC6LPYK3HWCZR7PVEZTMJHKG5WWP', '0');
  const sim = await server.simulateTransaction(transaction(source, new Contract(id).call(method, ...args)));
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return scValToNative(sim.result.retval);
}

export const balance = (account) => view(usdc, 'balance', addr(account));
