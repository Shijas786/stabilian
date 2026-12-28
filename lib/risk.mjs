import { addr, pool, server, sym, vec, view } from '../scripts/stellar.mjs';
import deployment from '../deployment.json' with { type: 'json' };
import { portfolio, protectionPlan } from './plan.mjs';

export async function readPosition(address, options) {
  const [start, positions, assets, { oracle }, market] = await Promise.all([
    server.getLatestLedger(), view(pool, 'get_positions', addr(address)),
    view(pool, 'get_reserve_list'), view(pool, 'get_config'),
    view(deployment.deployments.guard.address, 'quote', sym('XLM'))
      .then(([price, timestamp]) => ({ price, timestamp, decimals: 7 }))
      .catch(() => null),
  ]);
  const indices = new Set([...Object.keys(positions.collateral), ...Object.keys(positions.liabilities)]);
  const [decimals, rows] = await Promise.all([
    view(oracle, 'decimals'),
    Promise.all([...indices].map(async index => {
      const asset = addr(assets[index]);
      const [reserve, quote] = await Promise.all([
        view(pool, 'get_reserve', asset), view(oracle, 'lastprice', vec(sym('Stellar'), asset)),
      ]);
      if (reserve.config.index !== Number(index)) throw new Error('Reserve mismatch');
      return { reserve, quote, b: positions.collateral[index] ?? 0n, d: positions.liabilities[index] ?? 0n };
    })),
  ]);
  const end = await server.getLatestLedger();
  if (end.sequence < start.sequence || end.sequence - start.sequence > 3) throw new Error('Retry snapshot');
  const now = BigInt(end.closeTime);
  return {
    network: 'testnet', pool, address, oracle, market,
    ledgers: [start.sequence, end.sequence], timestamp: end.closeTime,
    ...portfolio(rows, decimals, now),
    ...(options && { plan: protectionPlan(rows, decimals, now, options) }),
  };
}
