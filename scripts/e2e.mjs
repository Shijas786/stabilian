import { randomBytes } from 'node:crypto';
import { Contract, scValToNative } from '@stellar/stellar-sdk';
import { strict as assert } from 'node:assert';
import { setTimeout as delay } from 'node:timers/promises';
import deployment from '../deployment.json' with { type: 'json' };
import { defaultMarket, marketById } from '../lib/markets.mjs';
import {
  addr,
  balance,
  bytes,
  i128,
  invoke,
  market,
  freshFundedAccount,
  roles,
  server,
  struct,
  sym,
  u32,
  u64,
  nearTrigger,
  untilTriggered,
  projectedHealth,
  unit,
  vec,
  view,
  write,
} from './stellar.mjs';

const marketFlag = process.argv.indexOf('--market');
if (marketFlag >= 0 && !process.argv[marketFlag + 1]) throw new Error('Expected a market id after --market');
const selectedMarket = marketFlag < 0 ? defaultMarket : marketById(process.argv[marketFlag + 1]);
if (!selectedMarket) throw new Error('Unknown market id after --market');
const { borrower: borrowerRole, provider } = roles();
const { account: borrower, trustline, transfer } = selectedMarket.collateralSymbol === 'wETH' ?
  await freshFundedAccount(borrowerRole, selectedMarket, 500_000n) :
  { account: borrowerRole, trustline: null, transfer: null };
const owner = borrower.publicKey();
const seller = provider.publicKey();
const pool = selectedMarket.pool;
const guard = selectedMarket.guard;
const factory = selectedMarket.factory;
const request = (asset, kind, amount) =>
  struct({ address: addr(asset), request_type: u32(kind), amount: i128(amount) });
const result = {
  marketId: selectedMarket.id, pool, factory, guard, borrower: owner, provider: seller, transactions: {},
};
const path = selectedMarket.id === defaultMarket.id ? 'evidence.json' : `evidence-${selectedMarket.id}.json`;
const save = () => write(path, result);
if (transfer) {
  result.borrowerFunding = { address: owner, trustline, transfer };
  result.transactions.borrowerTrustline = { method: 'changeTrust', ...trustline };
  result.transactions.borrowerCollateralTransfer = {
    contract: selectedMarket.collateral, method: 'transfer', ...transfer,
  };
  save();
}
async function act(label, signer, id, method, ...args) {
  const tx = await invoke(signer, id, method, ...args);
  result.transactions[label] = { contract: id, method, ...tx };
  save();
  return tx.value;
}

const position = () => view(pool, 'get_positions', addr(owner));
const index = (await view(pool, 'get_reserve', addr(selectedMarket.debt))).config.index;
const debt = async () => (await position()).liabilities[index] || 0n;
const now = () => Math.floor(Date.now() / 1000);
const premium = unit;
let payout = 20n * unit;

const price = await view(guard, 'price', sym(selectedMarket.oracleAsset));
result.initialPrice = price;
if (selectedMarket.id === defaultMarket.id) {
  const strictGuard = deployment.deployments.strictGuard.address;
  await assert.rejects(view(strictGuard, 'price', sym(selectedMarket.oracleAsset)), error => {
    result.staleCheck = { strictGuard, reason: error.message };
    return error.message.includes('Error(Contract, #5)');
  });
  result.staleCheck.ledger = (await server.getLatestLedger()).sequence;
}
const reserve = await view(pool, 'get_reserve', addr(selectedMarket.debt));
const outstanding = (await debt()) * reserve.data.d_rate / 1_000_000_000_000n;
if (outstanding <= payout * 2n) {
  const collateralAmount = outstanding ? 0n :
    selectedMarket.collateralSymbol === 'wETH' ? 500_000n : 1000n * unit;
  if (selectedMarket.collateralSymbol === 'wETH' && !outstanding) {
    let health = await projectedHealth(selectedMarket, owner, 60n * unit, collateralAmount);
    const borrow = health < 2n * unit ? 30n * unit : 60n * unit;
    if (borrow !== 60n * unit) health = await projectedHealth(selectedMarket, owner, borrow, collateralAmount);
    assert.ok(health >= 2n * unit, 'Projected Blend health is below 2 even at a 30 USDC borrow.');
    payout = borrow / 3n;
    result.opening = { collateral: collateralAmount, borrow, projectedHealth: health };
    await act('supplyCollateral', borrower, pool, 'submit', addr(owner), addr(owner), addr(owner),
      vec(request(selectedMarket.collateral, 2, collateralAmount)));
    await act('borrow', borrower, pool, 'submit', addr(owner), addr(owner), addr(owner),
      vec(request(selectedMarket.debt, 4, borrow)));
  } else {
    result.opening = { collateral: collateralAmount, borrow: 60n * unit - outstanding };
    payout = result.opening.borrow / 3n;
    await act(
      'open',
      borrower,
      pool,
      'submit',
      addr(owner),
      addr(owner),
      addr(owner),
      vec(...(collateralAmount ? [request(selectedMarket.collateral, 2, collateralAmount)] : []),
        request(selectedMarket.debt, 4, result.opening.borrow)),
    );
  }
}
result.initialPosition = await position();
assert.ok((await debt()) > 0n);

async function fund(label, trigger, seconds) {
  const start = now();
  const terms = { trigger, premium, payout, deadline: start + 60, expiry: start + seconds, grace: 10 };
  result[label] = { terms };
  const policy = await act(
    `${label}Create`,
    borrower,
    factory,
    'create_policy',
    bytes(randomBytes(32)),
    struct({
      borrower: addr(owner),
      market: market(guard, selectedMarket),
      trigger_price: i128(trigger),
      premium: i128(premium),
      max_payout: i128(payout),
      funding_deadline: u64(terms.deadline),
      expires_at: u64(terms.expiry),
      expiry_grace_period: u64(terms.grace),
    }),
  );
  console.log(label, policy);
  result[label].references = await view(policy, 'payment_refs');
  const providerBefore = await balance(seller, selectedMarket.debt);
  await act(`${label}Deposit`, borrower, policy, 'deposit_premium');
  assert.equal(await balance(policy, selectedMarket.debt), premium);
  await act(`${label}Fund`, provider, policy, 'fund', addr(seller));
  const collateral = await balance(policy, selectedMarket.debt);
  assert.equal(collateral, payout);
  const providerFunded = await balance(seller, selectedMarket.debt);
  assert.equal(providerFunded, providerBefore + premium - payout);
  Object.assign(result[label], { policy, providerBefore, providerFunded, collateral });
  save();
  return policy;
}

// A provider cannot be made to fund a vault the borrower could settle at once.
{
  const start = now();
  const rejected = await act('rejectedCreate', borrower, factory, 'create_policy', bytes(randomBytes(32)), struct({
    borrower: addr(owner), market: market(guard, selectedMarket), trigger_price: i128((price * 105n) / 100n),
    premium: i128(premium), max_payout: i128(payout), funding_deadline: u64(start + 60),
    expires_at: u64(start + 600), expiry_grace_period: u64(10),
  }));
  await act('rejectedDeposit', borrower, rejected, 'deposit_premium');
  await assert.rejects(view(rejected, 'fund', addr(seller)), /Error\(Contract, #15\)/);
  await delay(Math.max(0, start + 66 - now()) * 1000);
  await act('rejectedCancel', borrower, rejected, 'cancel_unfunded');
  assert.equal(await balance(rejected, selectedMarket.debt), 0n);
  result.rejected = { policy: rejected, reason: 'Error(Contract, #15)' };
  save();
}

// One tick under the live feed, then wait for the market itself to cross it.
const triggered = await fund('triggered', await nearTrigger(guard, selectedMarket.oracleAsset), 3600);
result.triggered.crossed = await untilTriggered(guard, result.triggered.terms.trigger, selectedMarket.oracleAsset);
const before = await debt();
await act('settle', borrower, triggered, 'settle');
const after = await debt();
const settled = await view(triggered, 'get');
assert.ok(after < before);
assert.equal(settled.repaid, payout);
assert.equal(await balance(triggered, selectedMarket.debt), 0n);
Object.assign(result.triggered, { before, after, settled });
save();
console.log('Blend debt shares', before, '->', after);
const expiring = await fund('expiring', price / 2n, 75);
await assert.rejects(view(expiring, 'settle'), /Error\(Contract, #8\)/);
const { expiry, grace } = result.expiring.terms;
await delay(Math.max(0, expiry + grace + 8 - now()) * 1000);
if (process.env.SHIELD_RELAY_URL) {
  const func = new Contract(expiring).call('expire').body.invokeHostFunctionOp.hostFunction;
  const response = await fetch(process.env.SHIELD_RELAY_URL, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ func: func.toXdr('base64'), auth: [] }),
  });
  assert.ok(response.ok, `Expiry sponsor HTTP ${response.status}`);
  const { data: { hash } } = await response.json();
  const tx = await server.pollTransaction(hash, { attempts: 40 });
  assert.equal(tx.status, 'SUCCESS');
  result.transactions.expire = { contract: expiring, method: 'expire', hash, ledger: tx.ledger,
    value: tx.returnValue && scValToNative(tx.returnValue), sponsored: true };
} else {
  await act('expire', provider, expiring, 'expire');
}
result.expiring.providerAfter = await balance(seller, selectedMarket.debt);
assert.equal(result.expiring.providerAfter, result.expiring.providerFunded + payout);
assert.equal(await balance(expiring, selectedMarket.debt), 0n);
result.expiring.final = await view(expiring, 'get');
save();
console.log('Repayment and provider refund verified.');
