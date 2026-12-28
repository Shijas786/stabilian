import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import deployment from '../deployment.json' with { type: 'json' };
import evidence from '../evidence.json' with { type: 'json' };
import { balance, server, view } from './stellar.mjs';

const { uploads, deployments } = deployment;
assert.equal(evidence.factory, deployments.factory.address);
assert.equal(evidence.guard, deployments.guard.address);
for (const [name, address] of [
  ['factory', evidence.factory],
  ['oracle_guard', evidence.guard],
  ['oracle_guard', deployments.strictGuard.address],
  ['policy', evidence.triggered.policy],
  ['policy', evidence.expiring.policy],
]) {
  const bytes = await server.getContractWasmByContractId(address);
  const hash = createHash('sha256').update(bytes).digest('hex');
  assert.equal(hash, uploads[name].wasmHash);
  if (process.argv.includes('--local')) {
    const wasm = readFileSync(`target/wasm32v1-none/release/shield_${name}.wasm`);
    assert.ok(wasm.equals(bytes), `Local ${name} differs from testnet`);
  }
  console.log(name, address, hash);
}

for (const [name, { hash, ledger }] of [uploads, deployments, evidence.transactions].flatMap(Object.entries)) {
  const response = await fetch(`https://horizon-testnet.stellar.org/transactions/${hash}`);
  assert.ok(response.ok, `${name}: Horizon HTTP ${response.status}`);
  const tx = await response.json();
  assert.ok(tx.successful);
  assert.equal(tx.hash, hash);
  assert.equal(tx.ledger, ledger);
  console.log(name, `https://stellar.expert/explorer/testnet/tx/${hash}`);
}

for (const [row, status] of [
  [evidence.triggered, 'Triggered'],
  [evidence.expiring, 'Expired'],
]) {
  const policy = await view(row.policy, 'get');
  assert.equal(policy.status[0], status);
  assert.equal(policy.provider, evidence.provider);
  assert.equal(policy.terms.borrower, evidence.borrower);
  assert.equal(policy.terms.market.pool, deployment.pool);
  assert.equal(policy.terms.market.oracle_guard, evidence.guard);
  assert.equal(policy.repaid, status === 'Triggered' ? BigInt(row.terms.payout) : 0n);
  assert.equal(await balance(row.policy), 0n);
}
assert.ok(BigInt(evidence.triggered.before) > BigInt(evidence.triggered.after));
assert.equal(
  BigInt(evidence.expiring.providerAfter) - BigInt(evidence.expiring.providerFunded),
  BigInt(evidence.expiring.terms.payout),
);
console.log('Verified contract code, transaction inclusion and final vault states.');
