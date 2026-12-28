import { Address, Operation, nativeToScVal } from '@stellar/stellar-sdk';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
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

const { admin } = roles();
const deployer = admin.publicKey();
const record = {
  network: 'testnet',
  deployer,
  pool,
  usdc,
  xlm,
  reflector,
  chainlink,
  feedId,
  uploads: {},
  deployments: {},
};
const checkpoint = () => write('deployment.json', record);

async function upload(name) {
  const wasm = readFileSync(`target/wasm32v1-none/release/shield_${name}.wasm`);
  const { hash, ledger, value } = await send(admin, Operation.uploadContractWasm({ wasm }));
  const wasmHash = Buffer.from(value);
  record.uploads[name] = { hash, ledger, wasmHash: wasmHash.toString('hex') };
  checkpoint();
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
  checkpoint();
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

const oracle = await upload('oracle_guard');
const guard = await deploy('guard', oracle, config(600));
console.log('XLM/USD', await view(guard, 'quote', sym('XLM')));
const policy = await upload('policy');
const factory = await upload('factory');
await deploy('factory', factory, addr(deployer), nativeToScVal('policy-v1'), bytes(policy), market(guard));
await deploy('strictGuard', oracle, config(1));
