import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Address, Networks, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import deployment from '../deployment.json' with { type: 'json' };
import evidence from '../evidence.json' with { type: 'json' };
import { balance, server, view } from './stellar.mjs';
import { checkApproval } from '../lib/keeper.mjs';
import { registeredVault } from '../lib/vault.mjs';
import crash from '../crash-evidence.json' with { type: 'json' };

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

async function receipt(hash, ledger) {
  assert.match(hash, /^[a-f0-9]{64}$/);
  const response = await fetch(`https://horizon-testnet.stellar.org/transactions/${hash}`);
  assert.ok(response.ok, `${hash}: Horizon HTTP ${response.status}`);
  const tx = await response.json();
  assert.ok(tx.successful);
  assert.equal(tx.hash, hash);
  if (ledger !== undefined) assert.equal(tx.ledger, ledger);
  return tx;
}

if (deployment.policyUpgrade) {
  await receipt(deployment.policyUpgrade.hash, deployment.policyUpgrade.ledger);
}
if (process.argv.includes('--crash')) {
  const tx = crash.transactions;
  assert.notEqual(tx.pool.value, deployment.pool);
  const instance = await server.getContractInstance(tx.pool.value);
  assert.equal(instance.executable.wasmHash.toXdr('hex'), crash.poolHash);
  assert.equal((await server.getContractInstance(deployment.pool)).executable.wasmHash.toXdr('hex'), crash.poolHash);
  const saved = await view(tx.create.value, 'receipt');
  assert.deepEqual(JSON.parse(JSON.stringify(saved, (_, v) => typeof v === 'bigint' ? String(v) : v)), crash.receipt);
  assert.equal(saved[0].debt - saved[1].debt, 100000000n);
  assert.ok(saved[0].health < 10000000n && saved[1].health > 10000000n);
  assert.equal(saved[0].collateral_shares, saved[1].collateral_shares);
  assert.ok(tx.protectedAuction.ledger < tx.rescue.ledger && tx.controlAuction.ledger < tx.liquidation.ledger);
  assert.ok(BigInt(crash.final.control.xlmCollateral) < BigInt(crash.initial.control.xlmCollateral));
  for (const { hash, ledger } of Object.values(tx)) await receipt(hash, ledger);
  console.log('Verified isolated Blend pool, transactions and repayment receipt');
}

for (const [name, { hash, ledger }] of [uploads, deployments, evidence.transactions].flatMap(Object.entries)) {
  await receipt(hash, ledger);
  console.log(name, `https://stellar.expert/explorer/testnet/tx/${hash}`);
}

for (const [row, status] of [
  [evidence.triggered, 'Triggered'],
  [evidence.expiring, 'Expired'],
]) {
  const policy = await view(row.policy, 'get');
  const references = await view(row.policy, 'payment_refs');
  assert.deepEqual(references, row.references);
  for (const [index, ref] of references.entries()) {
    const raw = Buffer.from(StrKey.decodeMuxedContract(ref));
    assert.equal(StrKey.encodeContract(raw.subarray(0, 32)), row.policy);
    assert.equal(raw.readBigUInt64BE(32), BigInt(index + 1));
  }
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
for (const [flag, path] of [['--passkey', 'passkey-evidence.json'], ['--offline', 'offline-passkey-evidence.json'],
  ['--extended', 'extended-passkey-evidence.json']]) {
  if (!process.argv.includes(flag)) continue;
  const record = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(record.factory, evidence.factory);
  const offline = flag !== '--passkey';
  const state = offline ? await registeredVault(record.index, record.vault) : await view(record.vault, 'get');
  if (flag === '--extended') assert.ok(state.terms.expires_at - state.created_at > 5n * 86400n);
  for (const [step, hash] of Object.entries(record.transactions)) {
    const tx = await receipt(hash);
    if (!['transfer', 'fund'].includes(step)) assert.ok(tx.fee_bump_transaction, step);
    if (offline && step === 'fund') assert.ok(record.approvedAt < tx.ledger);
    if (offline && step === 'settle') {
      const envelope = TransactionBuilder.fromXDR(tx.envelope_xdr, Networks.TESTNET);
      const op = envelope.innerTransaction.operations[0];
      const expiration = await checkApproval(op.auth[0].toXdr('base64'), record.vault, state.terms, tx.ledger - 1);
      if (record.expiration) assert.equal(expiration, record.expiration);
    }
    console.log(step, `https://stellar.expert/explorer/testnet/tx/${hash}`);
  }
  assert.equal(state.terms.borrower, record.address);
  assert.equal(state.status[0], 'Triggered');
  assert.ok(BigInt(record.before) > BigInt(record.after));
  assert.equal(await balance(record.vault), 0n);
}
for (const [flag, path] of [['--offline', 'offline-evidence.json'], ['--health', 'health-evidence.json']]) {
  if (!process.argv.includes(flag)) continue;
  const record = JSON.parse(readFileSync(path, 'utf8'));
  for (const row of flag === '--health' ? [record.refund] : [record.repayment, record.refund]) {
    const triggered = row === record.repayment;
    for (const { hash, ledger } of [row.create, row.deposit, row.fund]) {
      await receipt(hash, ledger);
    }
    assert.ok(row.approvedAt < row.fund.ledger && row.fund.ledger < row.result.ledger);
    const state = await registeredVault(row.index, row.vault);
    if (flag === '--health') {
      assert.ok(state.terms.trigger_price < 0n);
      const funding = await receipt(row.fund.hash, row.fund.ledger);
      const op = TransactionBuilder.fromXDR(funding.envelope_xdr, Networks.TESTNET).operations[0];
      assert.equal(op.func.invokeContract.functionName.toString(), 'fund_health');
    }
    assert.equal(state.status[0], triggered ? 'Triggered' : 'Expired');
    assert.equal(state.terms.borrower, record.owner);
    assert.equal(state.provider, record.provider);
    assert.equal(state.repaid, triggered ? BigInt(row.locked) : 0n);
    assert.equal(await balance(row.vault), 0n);
    const tx = await receipt(row.result.hash, row.result.ledger);
    const envelope = TransactionBuilder.fromXDR(tx.envelope_xdr, Networks.TESTNET);
    const inner = envelope.innerTransaction ?? envelope;
    assert.equal(inner.source, row.result.source);
    assert.notEqual(inner.source, record.owner);
    const { func, auth } = inner.operations[0];
    assert.equal(Address.fromScAddress(func.invokeContract.contractAddress).toString(), row.vault);
    assert.equal(func.invokeContract.functionName.toString(), triggered ? 'settle' : 'expire');
    if (triggered) {
      assert.equal(await checkApproval(auth[0].toXdr('base64'), row.vault,
        state.terms, row.result.ledger - 1), row.expiration);
      assert.ok(BigInt(row.after) < BigInt(row.before));
    } else {
      assert.equal(auth.length, 0);
      assert.equal(row.after, row.before);
      assert.equal(BigInt(row.providerAfter) - BigInt(row.providerBefore), BigInt(row.locked));
    }
    console.log(state.status[0], row.result.hash);
  }
}
console.log('Verified contract code, transaction inclusion, payment references and final vault states.');
