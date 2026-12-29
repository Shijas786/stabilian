import { Address, Operation, nativeToScVal } from '@stellar/stellar-sdk';
import { readFileSync, renameSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import live from '../deployment.json' with { type: 'json' };
import { defaultMarket } from '../lib/markets.mjs';
import {
  addr,
  bytes,
  chainlink,
  feedId,
  market,
  pool,
  reflector,
  roles,
  send,
  struct,
  sym,
  u32,
  u64,
  usdc,
  vec,
  view,
  write,
  xlm,
} from './stellar.mjs';

if (live.network !== 'testnet' || defaultMarket.pool !== pool || defaultMarket.collateral !== xlm ||
    defaultMarket.debt !== usdc || defaultMarket.oracleAsset !== 'XLM') {
  throw Error('Expected the shared Blend testnet XLM/USDC pool as the default market.');
}
const { admin } = roles();
const deployer = admin.publicKey();
const record = {
  ...live,
  network: 'testnet',
  deployer,
  pool,
  usdc,
  xlm,
  reflector,
  chainlink,
  feedId,
  uploads: { ...live.uploads },
  deployments: { ...live.deployments },
};

async function upload(name) {
  const wasm = readFileSync(`target/wasm32v1-none/release/shield_${name}.wasm`);
  const { hash, ledger, value } = await send(admin, Operation.uploadContractWasm({ wasm }));
  const wasmHash = Buffer.from(value);
  record.uploads[name] = { hash, ledger, wasmHash: wasmHash.toString('hex') };
  return wasmHash;
}

async function deploy(name, wasmHash, ...constructorArgs) {
  const { hash, ledger, value } = await send(
    admin,
    Operation.createCustomContract({
      address: new Address(deployer),
      wasmHash,
      salt: randomBytes(32),
      constructorArgs,
    }),
  );
  record.deployments[name] = { hash, ledger, address: value };
  console.log(name, value);
  return value;
}

function config(maxAge) {
  return struct({
    asset: sym('XLM'),
    max_deviation_bps: u32(150),
    sources: vec(
      struct({
        oracle: addr(reflector),
        feed: vec(sym('Sep40'), vec(sym('Other'), sym('XLM'))),
        max_age_seconds: u64(maxAge),
      }),
      struct({
        oracle: addr(chainlink),
        feed: vec(sym('Chainlink'), bytes(Buffer.from(feedId, 'hex'))),
        max_age_seconds: u64(14400),
      }),
    ),
  });
}

// The oracle guard is unchanged between releases, so a redeploy keeps the live one.
let guard = live.deployments?.guard?.address;
if (!guard) {
  const oracle = await upload('oracle_guard');
  guard = await deploy('guard', oracle, config(600));
  await deploy('strictGuard', oracle, config(1));
}
console.log('XLM/USD', await view(guard, 'quote', sym('XLM')));
const policy = await upload('policy');
const factory = await upload('factory');
const address = await deploy('factory', factory, addr(deployer), nativeToScVal('policy-v1'), bytes(policy), market(guard));

// Publish the new hashes and market addresses together, never a partial deployment.
record.markets = [{ ...defaultMarket, guard, factory: address }, ...live.markets.slice(1)];
const temp = `deployment.json.${process.pid}.tmp`;
write(temp, record);
renameSync(temp, 'deployment.json');
