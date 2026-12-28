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

// Both supply and repayment mint/burn a whole number of Blend shares.
export function protectionPlan(rows, decimals, now, { dropBps, targetBps, payout }) {
  const stressed = rows.map(row => row.reserve.asset !== xlm ? row : {
    ...row, quote: { ...row.quote, price: row.quote.price * (10000n - dropBps) / 10000n },
  });
  const base = portfolio(stressed, decimals, now);
  const usd = stressed.find(row => row.reserve.asset === usdc);
  const lumen = stressed.find(row => row.reserve.asset === xlm);
  if (!usd?.d || !lumen?.b) return null;
  const target = targetBps * 10n ** BigInt(decimals);
  function assess(amount, repay) {
    const position = stressed.map(row => {
      if (repay && row === usd) {
        const shares = amount * rate / usd.reserve.data.d_rate;
        return { ...row, d: shares < row.d ? row.d - shares : 0n };
      }
      if (!repay && row === lumen) {
        return { ...row, b: row.b + amount * rate / lumen.reserve.data.b_rate };
      }
      return row;
    });
    return portfolio(position, decimals, now);
  }
  const healthy = risk => !risk.debt || risk.collateral * 10000n >= risk.debt * targetBps;
  function minimum(repay, high) {
    if (healthy(base)) return 0n;
    if (!healthy(assess(high, repay))) return null;
    let low = 0n;
    while (low + 1n < high) {
      const mid = (low + high) / 2n;
      if (healthy(assess(mid, repay))) high = mid;
      else low = mid;
    }
    return high;
  }
  const applied = payout > base.usdcDebt ? base.usdcDebt : payout;
  const after = assess(applied, true);
  return {
    dropBps, stressedBlendPrice: lumen.quote.price, targetHealth: ceil(target, 10000n),
    stressedHealth: base.healthFactor, repayUsdc: minimum(true, base.usdcDebt),
    addXlm: minimum(false, (1n << 63n) - 1n),
    payout: applied, remainingUsdcDebt: after.usdcDebt, afterHealth: after.healthFactor,
    meetsTarget: healthy(after),
  };
}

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
