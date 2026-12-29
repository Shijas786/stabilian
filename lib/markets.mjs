import deployment from '../deployment.json' with { type: 'json' };

export const markets = deployment.markets;
if (!Array.isArray(markets) || !markets[0]?.id) {
  throw new Error('Restore deployment.json with a non-empty markets list before continuing.');
}
export const defaultMarket = markets[0];

export function marketById(id) {
  if (id === undefined || id === null) return defaultMarket;
  return markets.find(market => market.id === id) ?? null;
}

export function marketFields(market) {
  return {
    collateral: market.collateral,
    payout_asset: market.debt,
    pool: market.pool,
    oracle_asset: market.oracleAsset,
    oracle_guard: market.guard,
  };
}

function matchesMarket(terms, market) {
  const values = terms?.market;
  return values && Object.entries(marketFields(market)).every(([key, value]) => values[key] === value);
}

export function marketForVault(terms, factory) {
  return markets.find(market =>
    (!factory || market.factory === factory) && matchesMarket(terms, market)) ?? null;
}
