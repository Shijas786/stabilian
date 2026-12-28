import { addr, pool, server, sym, unit, usdc, vec, view, xlm } from '../scripts/stellar.mjs';
import deployment from '../deployment.json' with { type: 'json' };

const rate = 1_000_000_000_000n;
const ceil = (n, d) => (n + d - 1n) / d;

export function portfolio(rows, decimals, now) {
  let collateral = 0n;
  let debt = 0n;
  const reserves = rows.map(({ reserve, quote, b, d }) => {
    const { config, data, scalar, asset } = reserve;
    const { timestamp, price } = quote;
    if (price <= 0n || timestamp > now || now - timestamp > 86400n) {
      throw new Error('Invalid Blend price');
    }
    // Match Blend v2 PositionData, including both stages of directional rounding.
    const supplied = b * data.b_rate / rate;
    const borrowed = ceil(d * data.d_rate, rate);
    const effective = supplied * BigInt(config.c_factor) / unit;
    const adjusted = borrowed ? ceil(borrowed * unit, BigInt(config.l_factor)) : 0n;
    const collateralBase = price * effective / scalar;
    const liabilityBase = ceil(price * adjusted, scalar);
    collateral += collateralBase;
    debt += liabilityBase;
    return { asset, scalar, supplied, borrowed, price, timestamp, effective, collateralBase, liabilityBase };
  });
  const lumen = reserves.find(r => r.asset === xlm);
  let xlmThreshold = null;
  if (debt && lumen?.effective && !lumen.borrowed) {
    const required = debt - (collateral - lumen.collateralBase);
    // Smallest safe oracle tick with every other price and rate held constant.
    xlmThreshold = required > 0n ? ceil(required * lumen.scalar, lumen.effective) : 0n;
  }
  return {
    decimals, reserves, collateral, debt,
    healthFactor: debt ? collateral * 10n ** BigInt(decimals) / debt : null,
    liquidatable: collateral < debt,
    xlmThreshold,
    usdcDebt: reserves.find(r => r.asset === usdc)?.borrowed ?? 0n,
    xlmCollateral: lumen?.supplied ?? 0n,
  };
}

export async function readPosition(address) {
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
  return {
    network: 'testnet', pool, address, oracle, market,
    ledgers: [start.sequence, end.sequence], timestamp: end.closeTime,
    ...portfolio(rows, decimals, BigInt(end.closeTime)),
  };
}
