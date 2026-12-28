import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Address, Contract, Operation, nativeToScVal } from '@stellar/stellar-sdk';
import deployment from '../deployment.json' with { type: 'json' };
import {
  addr, bytes, chainlink, i128, market as marketScVal, pool, reflector, roles, send, server,
  struct, sym, u32, u64, unit, vec, view, write, xlm,
} from './stellar.mjs';

const deployer = roles().admin;
const owner = deployer.publicKey();
const file = fileURLToPath(new URL('../deployment.json', import.meta.url));
const checkpoint = () => write(file, deployment);
const ethFeedId = '01d585327c000332000000000000000000000000000000000000000000000000';

async function step(market, name, execute) {
  market.transactions ??= {};
  if (market.transactions[name]) return market.transactions[name].value;
  const receipt = await execute();
  market.transactions[name] = receipt;
  checkpoint();
  return receipt.value;
}

function customContract(wasmHash, ...constructorArgs) {
  return send(deployer, Operation.createCustomContract({
    address: new Address(owner), wasmHash, salt: randomBytes(32), constructorArgs,
  }));
}

async function deploy(market, key, wasmHash, ...constructorArgs) {
  if (market[key]) return market[key];
  market[key] = await step(market, `deploy_${key}`, () =>
    customContract(wasmHash, ...constructorArgs));
  checkpoint();
  return market[key];
}

function guardConfig() {
  return struct({
    asset: sym('ETH'),
    max_deviation_bps: u32(150),
    sources: vec(
      struct({
        oracle: addr(reflector),
        feed: vec(sym('Sep40'), vec(sym('Other'), sym('ETH'))),
        max_age_seconds: u64(600),
      }),
      struct({
        oracle: addr(chainlink),
        feed: vec(sym('Chainlink'), bytes(Buffer.from(ethFeedId, 'hex'))),
        max_age_seconds: u64(14400),
      }),
    ),
  });
}

async function verifyEthSources() {
  const id = bytes(Buffer.from(ethFeedId, 'hex'));
  const [description, reflectorData, chainlinkRound, ledger] = await Promise.all([
    view(chainlink, 'description', id),
    view(reflector, 'lastprice', vec(sym('Other'), sym('ETH'))),
    view(chainlink, 'latest_round', id, u32(18)),
    server.getLatestLedger(),
  ]);
  if (description !== 'ETH/USD' || !reflectorData?.price || !chainlinkRound?.answer) {
    throw new Error('The requested ETH oracle sources are unavailable');
  }
  const now = BigInt(ledger.closeTime);
  if (now < BigInt(reflectorData.timestamp) || now - BigInt(reflectorData.timestamp) > 600n ||
      now < BigInt(chainlinkRound.timestamp) || now - BigInt(chainlinkRound.timestamp) > 14400n) {
    throw new Error('A requested ETH oracle source is stale');
  }
  return { reflectorData, chainlinkRound };
}

async function deployEthGuard(market) {
  const sources = await verifyEthSources();
  const wasmHash = Buffer.from(deployment.uploads.oracle_guard.wasmHash, 'hex');
  const guard = await deploy(market, 'guard', wasmHash, guardConfig());
  const quote = await view(guard, 'quote', sym('ETH'));
  market.oracleQuote = { price: String(quote[0]), timestamp: String(quote[1]) };
  checkpoint();
  console.log('ETH sources', JSON.stringify({
    reflector: { price: String(sources.reflectorData.price), timestamp: String(sources.reflectorData.timestamp) },
    chainlink: { answer: String(sources.chainlinkRound.answer), timestamp: String(sources.chainlinkRound.timestamp) },
    feedId: ethFeedId,
    guard: market.guard,
    quote: { price: String(quote[0]), timestamp: String(quote[1]) },
  }));
}

async function deployFixture(market) {
  if (!deployment.uploads.crash_fixture?.wasmHash) {
    const wasm = readFileSync('target/wasm32v1-none/release/crash_fixture.wasm');
    const receipt = await send(deployer, Operation.uploadContractWasm({ wasm }));
    deployment.uploads.crash_fixture = {
      hash: receipt.hash,
      ledger: receipt.ledger,
      wasmHash: Buffer.from(receipt.value).toString('hex'),
    };
    checkpoint();
  }
  return deploy(market, 'fixture', Buffer.from(deployment.uploads.crash_fixture.wasmHash, 'hex'),
    addr(owner), addr(xlm));
}

async function deployStabilianPool(market) {
  const fixture = await deployFixture(market);
  const live = await server.getContractInstance(pool);
  const wasmHash = live.executable.wasmHash.toXdr('hex');
  if (wasmHash !== 'a41fc53d6753b6c04eb15b021c55052366a4c8e0e21bc72700f461264ec1350e') {
    throw new Error('TestnetV2 Blend pool Wasm hash did not match the requested pool code');
  }
  const isolated = await deploy(market, 'pool', Buffer.from(wasmHash, 'hex'),
    addr(owner), nativeToScVal('Stabilian XLM pool'), addr('CAZOKR2Y5E2OSWSIBRVZMJ47RUTQPIGVWSAQ2UISGAVC46XKPGDG5PKI'),
    u32(1000000), u32(8), i128(0), addr(fixture), addr(fixture));

  for (const [label, asset] of [['xlm', market.collateral], ['usdc', market.debt]]) {
    const { config } = await view(pool, 'get_reserve', addr(asset));
    const settings = struct(Object.fromEntries(Object.entries(config).map(([key, value]) => [
      key, key === 'supply_cap' ? i128(value) : key === 'enabled' ? nativeToScVal(value) : u32(value),
    ])));
    await step(market, `queue_${label}`, () =>
      send(deployer, new Contract(isolated).call('queue_set_reserve', addr(asset), settings)));
    await step(market, `set_${label}`, () =>
      send(deployer, new Contract(isolated).call('set_reserve', addr(asset))));
  }
  await step(market, 'activate_pool', () =>
    send(deployer, new Contract(isolated).call('set_status', u32(0))));

  if (existsSync('/home/ubuntu/audit/all2.log')) {
    const provider = roles().provider;
    const account = addr(provider.publicKey());
    const request = struct({ address: addr(market.debt), request_type: u32(0), amount: i128(150n * unit) });
    await step(market, 'seed_usdc', () =>
      send(provider, new Contract(isolated).call('submit', account, account, account, vec(request))));
  } else {
    console.log('Liquidity seed skipped until /home/ubuntu/audit/all2.log exists');
  }
}

async function deployFactory(market) {
  const wasmHash = Buffer.from(deployment.uploads.factory.wasmHash, 'hex');
  return deploy(market, 'factory', wasmHash,
    addr(owner), nativeToScVal('policy-v1'),
    bytes(Buffer.from(deployment.uploads.policy.wasmHash, 'hex')),
    marketScVal(market.guard, market));
}

const stabilian = deployment.markets.find(market => market.id === 'stabilian-xlm');
await deployStabilianPool(stabilian);
await deployFactory(stabilian);

const weth = deployment.markets.find(market => market.id === 'testnet-weth');
weth.chainlinkFeedId = ethFeedId;
await deployEthGuard(weth);
await deployFactory(weth);

console.log('Markets', JSON.stringify(deployment.markets.map(({ id, pool: marketPool, guard, factory, transactions }) => ({
  id, pool: marketPool, guard, factory, transactions,
})), (_, value) => typeof value === 'bigint' ? value.toString() : value, 2));
