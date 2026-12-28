import { Address, Operation } from '@stellar/stellar-sdk';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { addr, i128, invoke, roles, send, unit, usdc, write, xlm } from './stellar.mjs';

const { admin, provider } = roles();
const wasm = readFileSync('target/wasm32v1-none/release/stabilian_faucet.wasm');
const upload = await send(admin, Operation.uploadContractWasm({ wasm }));
const wasmHash = Buffer.from(upload.value);
const { value: address, hash } = await send(admin, Operation.createCustomContract({
  address: new Address(admin.publicKey()), wasmHash, salt: randomBytes(32),
  constructorArgs: [addr(xlm), addr(usdc)],
}));
const record = { address, hash, wasmHash: wasmHash.toString('hex') };
write('faucet.json', record);
for (const [asset, amount] of [[xlm, 5000n], [usdc, 500n]]) {
  const transfer = await invoke(provider, asset, 'transfer', addr(provider.publicKey()),
    addr(address), i128(amount * unit));
  record[asset] = transfer.hash;
  write('faucet.json', record);
}
