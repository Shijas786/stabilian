import { addr, server, sym, vec, view } from '../scripts/stellar.mjs';
import { defaultMarket } from './markets.mjs';
import { portfolio, protectionPlan } from './plan.mjs';

export async function healthReading(vault, simulate = view) {
  try {
    const { health, timestamp } = await simulate(vault, 'risk');
    if (health == null) return { code: 'ineligible' };
    return { code: 'eligible', quote: [health, timestamp] };
  } catch (error) {
    // PolicyError codes from risk(), distinct from a failed RPC request.
    const code = error.message?.match(/Error\(Contract, #(\d+)\)/)?.[1];
    return { code: ({ 10: 'invalidPosition', 13: 'invalidQuote', 14: 'exposureChanged' })[code] ?? 'unavailable' };
  }
}

export async function readPosition(address, options, config = defaultMarket) {
  const [start, positions, assets, { oracle }, quote] = await Promise.all([
    server.getLatestLedger(), view(config.pool, 'get_positions', addr(address)),
    view(config.pool, 'get_reserve_list'), view(config.pool, 'get_config'),
    view(config.guard, 'quote', sym(config.oracleAsset))
      .then(([price, timestamp]) => ({ price, timestamp, decimals: 7 }))
      .catch(() => null),
  ]);
  const indices = new Set([...Object.keys(positions.collateral), ...Object.keys(positions.liabilities)]);
  const [decimals, rows] = await Promise.all([
    view(oracle, 'decimals'),
    Promise.all([...indices].map(async index => {
      const asset = addr(assets[index]);
      const [reserve, quote] = await Promise.all([
        view(config.pool, 'get_reserve', asset), view(oracle, 'lastprice', vec(sym('Stellar'), asset)),
      ]);
      if (reserve.config.index !== Number(index)) throw new Error('Reserve mismatch');
      return { reserve, quote, b: positions.collateral[index] ?? 0n, d: positions.liabilities[index] ?? 0n };
    })),
  ]);
  const end = await server.getLatestLedger();
  if (end.sequence < start.sequence || end.sequence - start.sequence > 3) throw new Error('Retry snapshot');
  const now = BigInt(end.closeTime);
  return {
    network: 'testnet', pool: config.pool, marketId: config.id, address, oracle, market: quote,
    ledgers: [start.sequence, end.sequence], timestamp: end.closeTime,
    ...portfolio(rows, decimals, now, config),
    ...(options && { plan: protectionPlan(rows, decimals, now, options, config) }),
  };
}
