import deployment from '../deployment.json' with { type: 'json' };
import { snapshotPlan } from '../lib/plan.mjs';
import { $, el } from './dialog.mjs';
import { date, number, phase, price, totals } from './portfolio.mjs';

const text = (id, value) => { $(id).textContent = value; };
const count = (n, label) => `${n} ${label}${n === 1 ? '' : 's'}`;
const usd = value => value == null ? 'Unavailable' : `${number(value)} USDC`;
const percent = (a, b) => b ? `${Number(a * 1000n / b) / 10}%` : '0%';
const quote = (raw, places) => raw == null ? 'Unavailable' :
  `$${number(raw, places, Number(raw) < 10 ** (places - 3) ? places : 4)}`;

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

function renderProvider({ rows, address, funds, position: p, partial }, totals, browse) {
  const { locked, mine, premium, repaid, active } = totals;
  const available = funds && BigInt(funds.usdc);
  const open = rows.filter(r => phase(r, +p.timestamp) === 'Open' && r.state.terms.borrower !== address);
  const share = funds ? percent(locked, locked + available) : null;
  text('headline', open.length ? `${count(open.length, 'open request')}\nfor protection` :
    partial ? 'No open requests\nin loaded vaults' : 'No open requests\nright now');
  text('committed', usd(locked));
  text('liquid', usd(available));
  text('exposure', share ? `${share} of capital committed` : 'Balance unavailable');
  $('used').style.width = share ?? '0%';
  $('browse').onclick = () => browse('all');
  metrics('left', 'Your vaults', [
    ['Funded', mine.length], ['Active', active.length], ['Payouts', mine.filter(r => BigInt(r.state.repaid)).length],
  ]);
  metrics('right', 'Your payments', [
    ['Premiums received', usd(premium)], ['Repaid to Blend', usd(repaid)], ['Protection feed', price(p.market?.price)],
  ]);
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
  const limit = Number(p.xlmThreshold) / 10 ** p.decimals;
  const feed = p.market ? Number(p.market.price) / 10 ** p.market.decimals : 0;
  const scale = 91.3 / Math.max(today, limit, feed);
  for (const [label, value] of Object.entries({ today, current, limit, feed })) {
    chart.style.setProperty(`--${label}`, `${value * scale}%`);
  }
  chart.classList.toggle('no-feed', !p.market);
  chart.classList.toggle('projected', drop > 0);
  chart.classList.toggle('clustered', Math.abs(today - limit) * scale < 38);
  chart.classList.toggle('at-risk', current < limit);
  text('threshold', quote(p.xlmThreshold, p.decimals));
  text('price', quote(p.market?.price, p.market?.decimals));
  text('blendPrice', quote(blend, p.decimals));
  $('projection').hidden = !drop;
  text('projection', `Projected price · ${price(plan.stressedBlendPrice, p.decimals)}`);
  text('percent', `${drop}%`);
  $('drop').setAttribute('aria-valuetext', `${drop}% drop, ${price(plan.stressedBlendPrice, p.decimals)} per XLM`);
}

function headline(p, blend, plan, drop) {
  if (!BigInt(p.usdcDebt)) return 'No USDC debt\non Blend';
  if (!plan) return 'Your Blend position';
  if (drop) return plan.stressedBlendPrice < BigInt(p.xlmThreshold) ?
    `At a ${drop}% drop,\nthis loan is at risk` : `At a ${drop}% drop,\nhealth is ${number(plan.stressedHealth, p.decimals, 3)}`;
  if (p.liquidatable) return 'This loan is at risk\nof liquidation';
  if (!BigInt(p.xlmThreshold)) return 'Other collateral\ncovers this loan';
  const buffer = percent(blend - BigInt(p.xlmThreshold), blend);
  return buffer === '0%' ? 'XLM is near the\nliquidation threshold' : `XLM can fall ${buffer}\nbefore liquidation`;
}

function renderBorrower({ position: p, partial }, totals, { request, browse }) {
  const { covered, active, repaid } = totals;
  const debt = BigInt(p.usdcDebt);
  const blend = BigInt(p.reserves.find(row => row.asset === deployment.xlm)?.price ?? 0);
  const supported = debt && blend && p.xlmThreshold != null;
  $('risk').hidden = !supported;
  $('planner').hidden = !debt || !BigInt(p.xlmCollateral);
  text('warning', 'Blend price and the protection feed come from different sources and can differ. A payout may not arrive before liquidation.');
  if (!debt) {
    action('Open a Blend loan', 'Supply XLM as collateral and borrow USDC before requesting protection.', 'Open loan', request);
  } else if (active.length) {
    action('Protection funded', 'Review each vault to enable offline repayment. Debt changes can invalidate an approval.', 'Review vaults', () => browse('owner'));
  } else {
    action(partial ? 'No cover in loaded vaults' : 'This loan is not covered',
      'Choose a trigger price and pay a premium. Protection starts only when a provider locks the payout.', 'Request protection', request);
  }
  const trigger = active.length === 1 ? ` · Policy trigger ${price(active[0].state.terms.trigger_price)}` : '';
  $('freshness').append(`${!supported && p.market ? ` · ${price(p.market.price)}` : ''}${trigger} · Repaid ${usd(repaid)}`);

  return drop => {
    const plan = supported ? snapshotPlan(p, {
      dropBps: BigInt(Math.round(drop * 100)), targetBps: 15000n, payout: 0n,
    }) : null;
    text('headline', headline(p, blend, plan, drop));
    if (plan) setChart(p, blend, plan, drop);
    const health = plan?.stressedHealth ?? p.healthFactor;
    metrics('left', 'Your loan', [
      ['Borrowed', `${number(debt, 7, 3)} USDC`, 'debt'],
      ['Collateral', `${number(p.xlmCollateral, 7, 3)} XLM`],
      [drop ? 'Projected health' : 'Health factor', number(health, p.decimals, 4), 'hf'],
    ]);
    $('hf').classList.toggle('negative', health != null && BigInt(health) < 10n ** BigInt(p.decimals));
    metrics('right', 'Your protection', [
      ['Debt covered', percent(covered > debt ? debt : covered, debt)],
      ['Payout limit', usd(covered)],
      ['Payout for health 1.5', !plan ? '—' : plan.repayUsdc === 0n ? 'None' :
        plan.repayUsdc == null ? 'Not reachable' : usd(plan.repayUsdc)],
    ]);
  };
}

export function renderOverview(context, { request, browse }) {
  const { position: p, rows, address, provider, partial } = context;
  const summary = totals(rows, address, provider, +p.timestamp);
  text('ledger', `Ledger ${p.ledgers[1]}`);
  text('freshness', p.market ? `Protection feed updated ${date(p.market.timestamp)}` : 'Protection feed unavailable');
  $('partial').hidden = !partial;
  $('capital').hidden = !provider;
  $('risk').hidden = $('planner').hidden = provider;
  if (provider) return renderProvider(context, summary, browse);

  const update = renderBorrower(context, summary, { request, browse });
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
