import { defaultMarket, marketById } from './markets.mjs';

const unit = 10_000_000n;
const rate = 1_000_000_000_000n;
const ceil = (n, d) => (n + d - 1n) / d;

export function portfolio(rows, decimals, now, market = defaultMarket) {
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
    return { asset, scalar, supplied, borrowed, price, timestamp, effective, collateralBase, liabilityBase,
      b, d, bRate: data.b_rate, dRate: data.d_rate, cFactor: config.c_factor, lFactor: config.l_factor };
  });
  const collateralReserve = reserves.find(r => r.asset === market.collateral);
  let collateralThreshold = null;
  if (debt && collateralReserve?.effective && !collateralReserve.borrowed) {
    const required = debt - (collateral - collateralReserve.collateralBase);
    // Smallest safe oracle tick with every other price and rate held constant.
    collateralThreshold = required > 0n ? ceil(required * collateralReserve.scalar, collateralReserve.effective) : 0n;
  }
  return {
    decimals, reserves, collateral, debt,
    marketId: market.id, collateralAsset: market.collateral, debtAsset: market.debt,
    collateralSymbol: market.collateralSymbol, debtSymbol: market.debtSymbol, oracleAsset: market.oracleAsset,
    healthFactor: debt ? collateral * 10n ** BigInt(decimals) / debt : null,
    liquidatable: collateral < debt,
    collateralThreshold, xlmThreshold: market.collateralSymbol === 'XLM' ? collateralThreshold : null,
    debtBalance: reserves.find(r => r.asset === market.debt)?.borrowed ?? 0n,
    collateralBalance: collateralReserve?.supplied ?? 0n,
    usdcDebt: reserves.find(r => r.asset === market.debt)?.borrowed ?? 0n,
    xlmCollateral: market.collateralSymbol === 'XLM' ? collateralReserve?.supplied ?? 0n : 0n,
  };
}

// Both supply and repayment mint/burn a whole number of Blend shares.
export function protectionPlan(rows, decimals, now, { dropBps, targetBps, payout }, market = defaultMarket) {
  const stressed = rows.map(row => row.reserve.asset !== market.collateral ? row : {
    ...row, quote: { ...row.quote, price: row.quote.price * (10000n - dropBps) / 10000n },
  });
  const base = portfolio(stressed, decimals, now, market);
  const debtReserve = stressed.find(row => row.reserve.asset === market.debt);
  const collateralReserve = stressed.find(row => row.reserve.asset === market.collateral);
  if (!debtReserve?.d || !collateralReserve?.b) return null;
  const target = targetBps * 10n ** BigInt(decimals);
  function assess(amount, repay) {
    const position = stressed.map(row => {
      if (repay && row === debtReserve) {
        const shares = amount * rate / debtReserve.reserve.data.d_rate;
        return { ...row, d: shares < row.d ? row.d - shares : 0n };
      }
      if (!repay && row === collateralReserve) {
        return { ...row, b: row.b + amount * rate / collateralReserve.reserve.data.b_rate };
      }
      return row;
    });
    return portfolio(position, decimals, now, market);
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
  const applied = payout > base.debtBalance ? base.debtBalance : payout;
  const after = assess(applied, true);
  return {
    marketId: market.id, collateralSymbol: market.collateralSymbol, debtSymbol: market.debtSymbol,
    dropBps, stressedBlendPrice: collateralReserve.quote.price, targetHealth: ceil(target, 10000n),
    stressedHealth: base.healthFactor, repayUsdc: minimum(true, base.debtBalance),
    addCollateral: minimum(false, (1n << 63n) - 1n),
    addXlm: market.collateralSymbol === 'XLM' ? minimum(false, (1n << 63n) - 1n) : null,
    payout: applied, remainingUsdcDebt: after.debtBalance, afterHealth: after.healthFactor,
    meetsTarget: healthy(after),
  };
}

// Reuse the same ledger and share rounding for every step of the slider.
export function snapshotPlan({ reserves, decimals, timestamp, marketId }, options) {
  const rows = reserves.map(r => ({
    reserve: {
      asset: r.asset, scalar: BigInt(r.scalar),
      config: { c_factor: r.cFactor, l_factor: r.lFactor },
      data: { b_rate: BigInt(r.bRate), d_rate: BigInt(r.dRate) },
    },
    quote: { price: BigInt(r.price), timestamp: BigInt(r.timestamp) },
    b: BigInt(r.b), d: BigInt(r.d),
  }));
  return protectionPlan(rows, decimals, BigInt(timestamp), options, marketById(marketId) ?? defaultMarket);
}
