import { snapshotPlan } from '../lib/plan.mjs';
import { markets } from '../lib/markets.mjs';
import { triggerLabel } from './offer.mjs';
import { collateralMarket, healthIssue, heldCollateral, marketMismatch } from './portfolio.mjs';
import { $, el } from './dialog.mjs';
import { balanceAmount, date, number, phase, price, totals } from './portfolio.mjs';

const text = (id, value) => { $(id).textContent = value; };
const count = (n, label) => `${n} ${label}${n === 1 ? '' : 's'}`;
const usd = value => value == null ? 'Unavailable' : `${number(value)} USDC`;
const usdBalance = value => value == null ? 'Unavailable' : `${balanceAmount(value)} USDC`;
const percent = (a, b) => b ? `${Number(a * 1000n / b) / 10}%` : '0%';

function metrics(side, title, entries) {
  text(`${side}Title`, title);
  $(side).replaceChildren(...entries.flatMap(([key, value, id]) => {
    const item = el('dd', value);
    if (id) item.id = id;
    return [el('dt', key), item];
  }));
}

function action(title, message, label, onClick) {
  text('status', title);
  text('explain', message);
  text('primary', label);
  $('primary').onclick = onClick;
}

function renderProvider({ rows, address, funds, position: p, more }, totals, browse) {
  const { locked, mine, premium, repaid, active } = totals;
  const available = funds && BigInt(funds.debt ?? funds.usdc);
  const open = rows.filter(r => phase(r, +p.timestamp) === 'Open' && r.state.terms.borrower !== address);
  const share = funds ? percent(locked, locked + available) : null;
  text('headline', open.length ? `${count(open.length, 'open request')}\nfor protection` :
    more ? 'No open requests\nin loaded vaults' : 'No open requests\nright now');
  text('committed', usdBalance(locked));
  text('liquid', usdBalance(available));
  text('exposure', share ? `${share} of capital committed` : 'Balance unavailable');
  $('used').style.width = share ?? '0%';
  $('browse').onclick = () => browse('all');
  metrics('left', 'Your vaults', [
    ['Funded', mine.length], ['Active', active.length], ['Payouts', mine.filter(r => BigInt(r.state.repaid)).length],
  ]);
  metrics('right', 'Your payments', [
    ['Premiums received', usd(premium)], ['Repaid to Blend', usd(repaid)],
  ]);
  text('freshness', p.market ?
    `Protection feed ${price(p.market.price, p.market.decimals)} · updated ${date(p.market.timestamp)}` :
    'Protection feed unavailable');
  text('warning', 'A provider locks the full payout in a separate vault. Unused collateral can be reclaimed after expiry and the grace period.');
  if (open.length) {
    action('Fund a request', 'Receive the premium upfront. The full amount you lock can go toward the borrower’s Blend debt.', 'Browse requests', () => browse('open'));
  } else {
    action('Your funding history', 'Review vault balances, premiums and any collateral available to reclaim.', 'Review vaults', () => browse('owner'));
  }
}

function setChart(p, blend, plan, drop) {
  const chart = $('chart');
  const current = Number(plan.stressedBlendPrice) / 10 ** p.decimals;
  const today = Number(blend) / 10 ** p.decimals;
  const limit = Number(p.collateralThreshold) / 10 ** p.decimals;
  const feed = p.market ? Number(p.market.price) / 10 ** p.market.decimals : 0;
  const scale = 91.3 / Math.max(today, limit, feed);
  for (const [label, value] of Object.entries({ today, current, limit, feed })) {
    chart.style.setProperty(`--${label}`, `${value * scale}%`);
  }
  chart.classList.toggle('no-feed', !p.market);
  chart.classList.toggle('projected', drop > 0);
  chart.classList.toggle('clustered', Math.abs(today - limit) * scale < 38);
  chart.classList.toggle('below-limit', today < limit);
  chart.classList.toggle('at-risk', current < limit);
  text('threshold', price(p.collateralThreshold, p.decimals));
  text('price', price(p.market?.price, p.market?.decimals));
  text('blendPrice', price(blend, p.decimals));
  $('projection').hidden = !drop;
  text('projection', `Projected price · ${price(plan.stressedBlendPrice, p.decimals)}`);
  text('percent', `${drop}%`);
  $('drop').setAttribute('aria-valuetext', `${drop}% drop, ${price(plan.stressedBlendPrice, p.decimals)} per ${p.collateralSymbol}`);
}

function headline(p, blend, plan, drop, mismatch) {
  if (mismatch) return `No ${p.collateralSymbol}-backed loan\nin this market`;
  const threshold = BigInt(p.collateralThreshold ?? 0);
  if (p.liquidatable && (!plan || !drop)) return 'This loan is at risk\nof liquidation';
  if (!BigInt(p.debtBalance)) return `No ${p.debtSymbol} debt\non Blend`;
  if (!plan) return 'Your Blend position';
  if (drop) return plan.stressedBlendPrice < threshold ?
    `At a ${drop}% drop,\nthis loan is at risk` : `At a ${drop}% drop,\nhealth is ${number(plan.stressedHealth, p.decimals, 3)}`;
  if (!threshold) return 'Other collateral\ncovers this loan';
  const buffer = percent(blend - threshold, blend);
  return buffer === '0%' ? `${p.collateralSymbol} is near the\nliquidation threshold` :
    `${p.collateralSymbol} can fall ${buffer}\nbefore liquidation`;
}

function actualCollateral(p) {
  const held = heldCollateral(p);
  if (!held.length) return 'None';
  return held.map(row => {
    const market = markets.find(item => item.collateral === row.asset || item.debt === row.asset);
    const symbol = market?.collateral === row.asset ? market.collateralSymbol :
      market?.debt === row.asset ? market.debtSymbol : row.asset.slice(0, 8);
    return `${balanceAmount(row.supplied)} ${symbol}`;
  }).join(' · ');
}

function renderBorrower({ position: p, partial }, totals, { request, loan, browse, switchMarket }) {
  const { covered, active, repaid } = totals;
  const debt = BigInt(p.debtBalance);
  const blend = BigInt(p.reserves.find(row => row.asset === p.collateralAsset)?.price ?? 0);
  const mismatch = marketMismatch(p);
  const supported = debt && blend && p.collateralThreshold != null && !mismatch;
  $('risk').hidden = !supported;
  $('planner').hidden = mismatch || !debt || !BigInt(p.collateralBalance);
  $('risk').setAttribute('aria-label', `${p.collateralSymbol} prices`);
  document.querySelector('#drop-label')?.firstChild &&
    (document.querySelector('#drop-label').firstChild.textContent = `Blend ${p.collateralSymbol} drop (%)`);
  document.querySelector('#payout-label')?.firstChild &&
    (document.querySelector('#payout-label').firstChild.textContent = `Payout (${p.debtSymbol})`);
  text('warning', 'A payout may not arrive before liquidation.');
  if (mismatch) {
    const target = collateralMarket(p);
    const assets = actualCollateral(p);
    action('No market-matched loan',
      `This position holds ${assets} as collateral. ${target ? `Switch to ${target.name} to view the supported loan.` : 'Open a new loan with this market’s collateral.'}`,
      target ? `Switch to ${target.name}` : 'Open loan',
      target ? () => switchMarket(target.id) : loan);
  } else if (!debt) {
    action('Open a Blend loan', `Supply ${p.collateralSymbol} as collateral and borrow ${p.debtSymbol} before requesting protection.`, 'Open loan', request);
  } else if (totals.paused.length && !active.length) {
    action('No verified cover', healthIssue(totals.paused[0], p), 'Review vaults', () => browse('owner'));
  } else if (active.length) {
    action('Protection funded', 'Review each vault to enable offline repayment. Debt changes can invalidate an approval.', 'Review vaults', () => browse('owner'));
  } else {
    action(partial ? 'No cover in loaded vaults' : 'This loan is not covered',
      'Choose a Blend health or price trigger. Protection starts only when a provider locks the payout.', 'Request protection', request);
  }
  const trigger = active.length === 1 ? ` · ${triggerLabel(active[0].state.terms.trigger_price, active[0].market?.oracleAsset)}` : '';
  $('freshness').append(`${!supported && p.market ? ` · ${price(p.market.price)}` : ''}${trigger} · Repaid ${usd(repaid)}`);

  return drop => {
    const plan = supported ? snapshotPlan(p, {
      dropBps: BigInt(Math.round(drop * 100)), targetBps: 15000n, payout: 0n,
    }) : null;
    text('headline', headline(p, blend, plan, drop, mismatch));
    if (plan) setChart(p, blend, plan, drop);
    const health = plan?.stressedHealth ?? p.healthFactor;
    metrics('left', 'Your loan', [
      ['Borrowed', `${balanceAmount(debt)} ${p.debtSymbol}`, 'debt'],
      [mismatch ? 'Collateral assets' : 'Collateral', mismatch ? actualCollateral(p) :
        `${balanceAmount(p.collateralBalance)} ${p.collateralSymbol}`],
      mismatch ? ['Market pair', 'Not supported here'] :
        [drop ? 'Projected health' : 'Health factor', number(health, p.decimals, 4), 'hf'],
    ]);
    if (!mismatch) $('hf').classList.toggle('negative', health != null && BigInt(health) < 10n ** BigInt(p.decimals));
    metrics('right', 'Your protection', mismatch ? [
      ['Status', 'Unavailable for this collateral/debt pair'],
    ] : [
      [`Debt covered · ${p.debtSymbol}`, percent(covered > debt ? debt : covered, debt)],
      [`Payout limit · ${p.debtSymbol}`, usd(covered)],
      [`Payout for health 1.5 · ${p.debtSymbol}`, !plan ? '—' : plan.repayUsdc === 0n ? 'Not needed' :
        plan.repayUsdc == null ? 'Not reachable' : usd(plan.repayUsdc)],
    ]);
  };
}

export function renderOverview(context, { request, loan, browse, switchMarket }) {
  const { position: p, rows, address, provider, partial } = context;
  const summary = totals(rows, address, provider, +p.timestamp, provider ? null : p);
  $('coverage-alert').hidden = !summary.paused.length;
  text('coverage-alert', summary.paused.map(row =>
    `Policy #${row.index} · ${healthIssue(row, provider ? null : p, provider)}`).join(' '));
  text('ledger', `Ledger ${p.ledgers[1]}`);
  text('freshness', p.market ? `Protection feed updated ${date(p.market.timestamp)}` : 'Protection feed unavailable');
  $('partial').hidden = !partial;
  $('capital').hidden = !provider;
  $('risk').hidden = $('planner').hidden = provider;
  if (provider) return renderProvider(context, summary, browse);

  const update = renderBorrower(context, summary, { request, loan, browse, switchMarket });
  const slider = $('drop');
  const field = $('stress').elements.namedItem('drop');
  const move = (value, syncField = true) => {
    if (syncField) field.value = value;
    slider.value = value;
    text('plan', '');
    update(+slider.value);
  };
  slider.oninput = () => move(slider.value);
  $('reset').onclick = () => move('0');
  field.oninput = () => { if (field.validity.valid) move(field.value, false); };
  move('0');
}
