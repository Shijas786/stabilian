import {
  Account,
  Asset,
  Address,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { writeFileSync } from 'node:fs';
import { portfolio } from '../lib/plan.mjs';

export const server = new rpc.Server('https://soroban-testnet.stellar.org');
// The public RPC sheds simulations under load ("preflight queue full"); a short retry clears it.
const simulate = server.simulateTransaction.bind(server);
server.simulateTransaction = async (...args) => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await simulate(...args);
    } catch (error) {
      if (attempt >= 3) throw error;
      await new Promise(resolve => setTimeout(resolve, 600 * (attempt + 1)));
    }
  }
};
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
export const market = (guard, config = { pool, xlm, usdc, oracleAsset: 'XLM' }) =>
  struct({
    collateral: addr(config.collateral ?? config.xlm),
    payout_asset: addr(config.debt ?? config.usdc),
    pool: addr(config.pool),
    oracle_asset: sym(config.oracleAsset),
    oracle_guard: addr(config.guard ?? guard),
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

export async function freshFundedAccount(funder, market, amount) {
  const available = await view(market.collateral, 'balance', addr(funder.publicKey()));
  if (available < amount) {
    const format = value => `${value / unit}.${String(value % unit).padStart(7, '0')}`;
    throw new Error(`Borrower role has ${format(available)} ${market.collateralSymbol}; ${format(amount)} required.`);
  }
  const account = Keypair.random();
  await server.requestAirdrop(account.publicKey());
  const response = await fetch(`https://horizon-testnet.stellar.org/accounts/${funder.publicKey()}`);
  if (!response.ok) throw new Error(`Horizon HTTP ${response.status} for borrower trustlines`);
  const source = await response.json();
  const symbols = [market.collateralSymbol, market.debtSymbol].filter(symbol => symbol !== 'XLM');
  const transaction = new TransactionBuilder(await server.getAccount(account.publicKey()), {
    fee: '10000', networkPassphrase: Networks.TESTNET,
  });
  for (const symbol of symbols) {
    const trustline = source.balances.find(balance => balance.asset_code === symbol);
    if (!trustline) throw new Error(`Borrower role has no ${symbol} trustline to share.`);
    transaction.addOperation(Operation.changeTrust({
      asset: new Asset(symbol, trustline.asset_issuer),
    }));
  }
  const trustlines = transaction.setTimeout(90).build();
  trustlines.sign(account);
  const trustlineReceipt = await broadcast(trustlines);
  const transfer = await invoke(funder, market.collateral, 'transfer', addr(funder.publicKey()),
    addr(account.publicKey()), i128(amount));
  return { account, trustline: trustlineReceipt, transfer };
}

export async function view(id, method, ...args) {
  const source = new Account('GCABLEJ34ZMZQ7TQEV5KY6UFRINOAC6LPYK3HWCZR7PVEZTMJHKG5WWP', '0');
  const sim = await server.simulateTransaction(transaction(source, new Contract(id).call(method, ...args)));
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return scValToNative(sim.result.retval);
}

export async function projectedHealth(market, owner, debtAmount, collateralAmount = 0n) {
  const [positions, { oracle }, collateral, debt] = await Promise.all([
    view(market.pool, 'get_positions', addr(owner)),
    view(market.pool, 'get_config'),
    view(market.pool, 'get_reserve', addr(market.collateral)),
    view(market.pool, 'get_reserve', addr(market.debt)),
  ]);
  const debtShares = (debtAmount * 1_000_000_000_000n + debt.data.d_rate - 1n) / debt.data.d_rate;
  const collateralShares = collateralAmount * 1_000_000_000_000n / collateral.data.b_rate;
  const [decimals, collateralQuote, debtQuote, ledger] = await Promise.all([
    view(oracle, 'decimals'),
    view(oracle, 'lastprice', vec(sym('Stellar'), addr(market.collateral))),
    view(oracle, 'lastprice', vec(sym('Stellar'), addr(market.debt))),
    server.getLatestLedger(),
  ]);
  const rows = [
    { reserve: collateral, quote: collateralQuote, b: (positions.collateral[collateral.config.index] ?? 0n) + collateralShares,
      d: positions.liabilities[collateral.config.index] ?? 0n },
    { reserve: debt, quote: debtQuote, b: positions.collateral[debt.config.index] ?? 0n,
      d: (positions.liabilities[debt.config.index] ?? 0n) + debtShares },
  ];
  return portfolio(rows, decimals, BigInt(ledger.closeTime), market).healthFactor;
}

export const balance = (account, asset = usdc) => view(asset, 'balance', addr(account));

// Vaults reject funding once the feed is at or under the trigger, so receipts
// use a trigger one tick under the live price and wait for the market to cross it.
export async function nearTrigger(guard, asset = 'XLM') {
  return (await view(guard, 'quote', sym(asset)))[0] - 1n;
}

export async function untilTriggered(guard, trigger, asset = 'XLM', minutes = 55) {
  for (let i = 0; i < minutes * 4; i++) {
    const [price] = await view(guard, 'quote', sym(asset)).catch(() => []);
    if (price !== undefined && price <= trigger) return price;
    await new Promise(resolve => setTimeout(resolve, 15000));
  }
  throw new Error(`The feed stayed above ${trigger} for ${minutes} minutes`);
}
