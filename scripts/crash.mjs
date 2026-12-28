import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { Address, Operation, nativeToScVal } from '@stellar/stellar-sdk';
import { addr, bytes, i128, invoke, pool, roles, send, server, struct, sym, u32, u64, unit, usdc, vec, view, write, xlm } from './stellar.mjs';
import { portfolio } from '../lib/plan.mjs';

// A fresh, private testnet pool. Never manipulate the shared pool or its feeds.
const file = process.env.CRASH_RECORD || 'target/crash-run.json';
const { admin, borrower, provider } = roles();
const owner = admin.publicKey(), protectedId = borrower.publicKey(), controlId = provider.publicKey();
const run = existsSync(file) ? JSON.parse(readFileSync(file)) :
  { network: 'testnet', owner, protectedId, controlId, transactions: {} };
assert.equal(run.owner, owner);
const save = () => write(file, run);
async function step(name, execute) {
  if (!run.transactions[name]) {
    console.log(name);
    run.transactions[name] = await execute();
    save();
  }
  return run.transactions[name].value;
}
const call = (name, signer, id, method, ...args) =>
  step(name, () => invoke(signer, id, method, ...args));
async function upload(name) {
  const wasm = readFileSync(`target/wasm32v1-none/release/${name}.wasm`);
  const hex = await step(name, async () => {
    const tx = await send(admin, Operation.uploadContractWasm({ wasm }));
    return { ...tx, value: Buffer.from(tx.value).toString('hex') };
  });
  return Buffer.from(hex, 'hex');
}
const deploy = (name, wasmHash, ...constructorArgs) =>
  step(name, () => send(admin, Operation.createCustomContract({
    address: new Address(owner), salt: randomBytes(32), wasmHash, constructorArgs,
  })));
const fixture = await deploy('fixture', await upload('crash_fixture'), addr(owner), addr(xlm));
const digest = (await server.getContractInstance(pool)).executable.wasmHash.toXdr('hex');
assert.equal(digest, 'a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e');
run.poolHash = digest;
const isolated = await deploy('pool', Buffer.from(digest, 'hex'), addr(owner),
  nativeToScVal('Stabilian isolated crash test'), addr(fixture), u32(1000000), u32(8),
  i128(0), addr(fixture), addr(fixture));
assert.notEqual(isolated, pool);
for (const [label, asset] of [['XLM', xlm], ['USDC', usdc]]) {
  const { config } = await view(pool, 'get_reserve', addr(asset));
  const settings = struct(Object.fromEntries(Object.entries(config).map(([key, value]) => [
    key, key === 'supply_cap' ? i128(value) : key === 'enabled' ? nativeToScVal(value) : u32(value),
  ])));
  await call(`queue${label}`, admin, isolated, 'queue_set_reserve', addr(asset), settings);
  await call(`init${label}`, admin, isolated, 'set_reserve', addr(asset));
}
await call('activate', admin, isolated, 'set_status', u32(0));
const req = (address, type, amount) => struct({ address: addr(address), request_type: u32(type), amount: i128(amount) });
const submit = (name, signer, ...requests) => {
  const a = addr(signer.publicKey());
  return call(name, signer, isolated, 'submit', a, a, a, vec(...requests));
};
await submit('liquidity', provider, req(usdc, 0, 150n * unit));
await submit('liquidatorCollateral', admin, req(xlm, 2, 300n * unit));
for (const [name, signer] of [['protectedLoan', borrower], ['controlLoan', provider]]) {
  await submit(name, signer, req(xlm, 2, 100n * unit), req(usdc, 4, 30n * unit));
}
async function position(account) {
  const pos = await view(isolated, 'get_positions', addr(account));
  const rows = await Promise.all([xlm, usdc].map(async asset => {
    const reserve = await view(isolated, 'get_reserve', addr(asset));
    const quote = await view(fixture, 'lastprice', vec(sym('Stellar'), addr(asset)));
    const index = reserve.config.index;
    return { reserve, quote, b: pos.collateral[index] ?? 0n, d: pos.liabilities[index] ?? 0n };
  }));
  const ledger = await server.getLatestLedger();
  const { healthFactor, usdcDebt, xlmCollateral } = portfolio(rows, 7, BigInt(ledger.closeTime));
  return { ledger: ledger.sequence, healthFactor, usdcDebt, xlmCollateral, price: rows[0].quote.price };
}
async function snapshot(key) {
  if (!run[key]) {
    run[key] = { protected: await position(protectedId), control: await position(controlId) };
    save();
  }
}
const market = struct({ collateral: addr(xlm), payout_asset: addr(usdc), pool: addr(isolated),
  oracle_guard: addr(fixture), oracle_asset: sym('XLM') });
const factory = await deploy('factory', await upload('shield_factory'), addr(owner),
  nativeToScVal('policy-v1'), bytes(await upload('shield_policy')), market);
const now = Number((await server.getLatestLedger()).closeTime);
const vault = await call('create', borrower, factory, 'create_policy', bytes(randomBytes(32)), struct({
  borrower: addr(protectedId), market, premium: i128(unit / 2n), max_payout: i128(10n * unit),
  trigger_price: i128(-11000000), funding_deadline: u64(now + 1800), expires_at: u64(now + 7200),
  expiry_grace_period: u64(120),
}));
await call('deposit', borrower, vault, 'deposit_premium');
await call('fund', provider, vault, 'fund_health', addr(controlId), i128(11000000), i128(11800000));
await snapshot('initial');
await call('crash', admin, fixture, 'crash');
await snapshot('stressed');
for (const [tag, user] of [['protectedAuction', protectedId], ['controlAuction', controlId]]) {
  const args = [u32(0), addr(user), vec(addr(usdc)), vec(addr(xlm))];
  if (run.transactions[tag]) continue;
  for (const pct of [70, 75, 80, 85, 90, 95, 100, 65, 60, 55, 50]) {
    if (!await view(isolated, 'new_auction', ...args, u32(pct)).catch(() => null)) continue;
    await call(tag, admin, isolated, 'new_auction', ...args, u32(pct));
    break;
  }
  assert.ok(run.transactions[tag], 'No valid auction fraction');
}
await call('rescue', borrower, vault, 'settle');
run.receipt = await view(vault, 'receipt');
await submit('liquidation', admin, req(controlId, 6, 100));
await snapshot('final');
assert.ok(BigInt(run.stressed.protected.healthFactor) < unit && BigInt(run.stressed.control.healthFactor) < unit);
assert.ok(BigInt(run.final.protected.healthFactor) > unit);
assert.ok(BigInt(run.final.protected.xlmCollateral) >= BigInt(run.initial.protected.xlmCollateral));
assert.ok(BigInt(run.final.control.xlmCollateral) < BigInt(run.initial.control.xlmCollateral));
save();
console.log(run.final);
