import { $, api, button, close, details, el, explorer, fields, link, run, show } from './dialog.mjs';
import { amount, balanceAmount, collateralMarket, healthTriggerReason, marketMismatch, number, policyTerms, repaymentLimit, short } from './portfolio.mjs';
import { renderOverview } from './overview.mjs';
import { snapshotPlan } from '../lib/plan.mjs';
import { preview } from '../lib/underwriting.mjs';
import { healthNotice, riskRows, triggerLabel } from './offer.mjs';
import { renderVaults, inspect } from './vaults.mjs';
import { monitor } from './monitor.mjs';
import { nextStep, steps } from './guide.mjs';
import { passkeys } from './passkeys.mjs';
import { openLoan, createPolicy, claim, rebalance } from './position.mjs';
import { defaultMarket, marketById, markets } from '../lib/markets.mjs';
import evidence from '../offline-evidence.json' with { type: 'json' };
import crash from '../crash-evidence.json' with { type: 'json' };

$('compare').onclick = () => {
  const [before, after] = crash.receipt;
  const { initial, final, transactions } = crash;
  const tx = (name, label) => link(`${label} ↗`, `${explorer}/tx/${transactions[name].hash}`);
  show('Two loans, one price drop',
    el('p', 'Same Blend pool code, isolated on testnet with a controlled oracle. Both loans entered auction. The borrower signed the rescue before a liquidator filled the other auction.'),
    details([
      ['XLM price', `$${number(initial.protected.price)} → $${number(before.xlm)}`],
      ['Starting health', number(initial.protected.healthFactor)],
      ['Protected · debt', `${number(before.debt)} → ${number(after.debt)} USDC`],
      ['Health at payout', `${number(before.health)} → ${number(after.health)}`],
      ['XLM retained', `${number(final.protected.xlmCollateral)} of ${number(initial.protected.xlmCollateral)}`],
      ['Control · debt', `${number(crash.stressed.control.usdcDebt)} → ${number(final.control.usdcDebt)} USDC`],
      ['Control · health', `${number(crash.stressed.control.healthFactor)} → ${number(final.control.healthFactor)}`],
      ['Control · XLM retained', `${number(final.control.xlmCollateral)} of ${number(initial.control.xlmCollateral)}`],
    ]),
    el('p', 'The partial fill moved debt and collateral to the liquidator. This does not guarantee protection in a live market.'),
    ...[['crash', 'Oracle change'], ['protectedAuction', 'Protected auction'], ['rescue', 'Vault repayment'],
      ['controlAuction', 'Control auction'], ['liquidation', 'Partial liquidation']].map(([name, label]) => {
      const row = el('p');
      row.append(tx(name, label));
      return row;
    }));
};

let wallet, signer, watched, snapshot, stopMonitoring, generation = 0, pages = 2;
let activeMarket = marketById(new URLSearchParams(location.search).get('market')) ?? defaultMarket;
const providerMode = () => location.hash === '#provider';
const address = () => signer ?? watched ?? (providerMode() ? evidence.provider : evidence.owner);
const userWallet = () => wallet ??= passkeys();
const text = (id, value) => { $(id).textContent = value; };
const receipts = [];
try {
  const saved = JSON.parse(localStorage.getItem('stabilian.receipts'));
  if (Array.isArray(saved)) receipts.push(...saved.filter(r => /^[0-9a-f]{64}$/.test(r?.hash)));
} catch {}

function history() {
  const recent = receipts.filter(row => row.owner === address());
  $('history').hidden = recent.length === 0;
  $('transactions').replaceChildren(...recent.map(({ title, hash }) => {
    const row = el('div', '', 'row');
    row.append(el('span', title), link(`${short(hash)} ↗`, `${explorer}/tx/${hash}`));
    return row;
  }));
}

function marketPicker() {
  $('market-picker').replaceChildren(...markets.map(market => {
    const control = button('', () => selectMarket(market.id));
    control.title = market.name;
    control.replaceChildren(
      el('span', market.shortName, 'market-label full'),
      el('span', market.compactName ?? market.shortName, 'market-label compact'));
    if (market.proven === false) {
      const dot = el('span', '', 'market-unproven dot');
      dot.title = 'Not yet proven';
      dot.setAttribute('role', 'img');
      dot.setAttribute('aria-label', 'Not yet proven');
      control.append(el('span', 'Not yet proven', 'market-unproven full'),
        el('span', 'Unproven', 'market-unproven medium'), dot);
    }
    control.setAttribute('aria-pressed', String(market.id === activeMarket.id));
    return control;
  }));
}

function selectMarket(id) {
  const market = marketById(id);
  if (!market) return;
  activeMarket = market;
  const url = new URL(location.href);
  url.searchParams.set('market', market.id);
  window.history.replaceState(null, '', url);
  pages = 2;
  marketPicker();
  refresh();
}

function confirmed(title, hash, message) {
  receipts.unshift({ title, hash, owner: signer });
  try { localStorage.setItem('stabilian.receipts', JSON.stringify(receipts.slice(0, 50))); } catch {}
  show(title, el('p', message), link('View transaction ↗', `${explorer}/tx/${hash}`),
    button('Done', close, 'primary'));
  refresh();
}

function review(title, rows, explanation, submit, success = 'Transaction confirmed on Stellar testnet.') {
  if (!signer) return account();
  const owner = signer;
  show(title, details([['Signing account', owner], ...rows]), el('p', explanation),
    button('Sign with passkey', () => run('Confirm with your passkey…', async () => {
      if (owner !== signer) throw Error('Account changed. Refresh and review again.');
      const result = await submit(wallet, owner);
      confirmed(title, result.hash, success);
    }), 'primary'));
}

function account() {
  if (signer) {
    show('Connected passkey', details([['Account', signer]]),
      button('Copy address', () => run('Copying…', async () => {
        await navigator.clipboard.writeText(signer);
        text('notice', 'Address copied.');
      })),
      button('Disconnect', () => run('Disconnecting…', async () => {
        await wallet.disconnect();
        signer = wallet = watched = null;
        close();
        refresh();
      })));
    return;
  }
  const connect = create => run('Confirm on your device…', async () => {
    if (!window.PublicKeyCredential) throw Error('Open in a secure browser with passkey support.');
    if (create) {
      const result = await userWallet().create(providerMode() ? 'Provider' : 'Borrower');
      signer = result.address;
      confirmed('Passkey created', result.hash, 'Claim testnet assets to get started. Use a separate passkey for the other side of a policy.');
    } else {
      signer = await userWallet().connect(true);
      if (!signer) throw Error('No matching passkey. Create a new one or try the original device.');
      close();
      refresh();
    }
  });
  show('Connect to Stabilian',
    el('p', 'Use a passkey for sponsored Stellar testnet transactions. New here? Create a passkey, claim assets, then open a loan or fund someone else’s request.'),
    button('Use existing passkey', () => connect(false), 'primary'),
    button('Create a passkey', () => connect(true)),
    button('Look up a public address', lookup));
}

function lookup() {
  if (signer) return account();
  const form = fields('View a position', 'Public Stellar address · read only',
    [['id', 'Account or contract', address(), 'text']], ({ id }) => {
      if (!/^[GC][A-Z2-7]{55}$/.test(id)) throw Error('Enter a Stellar public address.');
      watched = id;
      close();
      refresh();
    }, 'View position');
  form.append(button('Use published account', () => { watched = null; close(); refresh(); }));
}

function loan() {
  const collateralSymbol = activeMarket.collateralSymbol;
  const debtSymbol = activeMarket.debtSymbol;
  fields('Open a Blend loan', `Supply ${collateralSymbol} as collateral and borrow ${debtSymbol} in one transaction.`,
    [['collateral', `Supply ${collateralSymbol}`, '40'], ['debt', `Borrow ${debtSymbol}`, '5']], input => {
      const collateral = amount(input.collateral), debt = amount(input.debt);
      if (collateral > BigInt(snapshot.funds.collateral)) throw Error(`Not enough ${collateralSymbol} available.`);
      review('Open loan', [[`Supply ${collateralSymbol}`, number(collateral)], [`Borrow ${debtSymbol}`, number(debt)]],
        'Interest accrues on debt. Blend may liquidate collateral when health falls below 1.',
        (w, owner) => openLoan(w, owner, collateral, debt, activeMarket));
    });
}

function requestPolicy() {
  const position = snapshot.position;
  const reason = healthTriggerReason(position, activeMarket);
  const health = button('Blend loan health · recommended', () => policyForm(true), 'primary');
  health.disabled = Boolean(reason);
  if (reason) health.title = reason;
  const options = [
    el('p', `The provider reviews this trigger before locking ${activeMarket.debtSymbol}. Blend loan health is recommended: it follows the same price Blend uses to liquidate. The ${activeMarket.oracleAsset} price feed is a separate source and can differ from Blend’s price.`),
    health,
  ];
  if (reason) options.push(el('small', reason));
  options.push(button(`${activeMarket.oracleAsset} price feed`, () => policyForm(false)));
  show('Choose a trigger', ...options);
}

function policyForm(health) {
  const { position, funds } = snapshot;
  const priceAsset = activeMarket.oracleAsset;
  if (!health && !position.market) return show('Price unavailable', el('p', 'Refresh when both feeds are available.'));
  const trigger = health ? '1.1' : String(Number(BigInt(position.market.price) * 90n / 100n) / 1e7);
  const source = health ? `Blend health ${number(position.healthFactor, position.decimals)}` : `Feed $${number(position.market.price)} per ${priceAsset}`;
  const form = fields('Request protection', `${source}. Borrowed ${number(position.debtBalance)} ${activeMarket.debtSymbol}. Providers can fund during the first half of the term, up to 24 hours. Up to six days including grace.`,
    [['payout', `Maximum payout · ${activeMarket.debtSymbol}`, '2'], ['premium', `Premium · ${activeMarket.debtSymbol}`, '0.1'],
      ['trigger', health ? 'Trigger · Blend health' : `Trigger · USD per ${priceAsset}`, trigger], ['hours', 'Duration · hours', '24']],
    input => {
      if (!/^\d{1,3}(\.\d{1,2})?$/.test(input.hours)) throw Error('Enter the duration in hours, for example 24 or 0.5.');
      const terms = policyTerms({ ...input, minutes: Math.round(input.hours * 60), health },
        position, funds.debt ?? funds.usdc, activeMarket);
      const plan = preview(position, terms.trigger, terms.payout, terms.expiry, activeMarket);
      review('Create policy', [[`Payout limit · ${activeMarket.debtSymbol}`, number(terms.payout)], [`Premium · ${activeMarket.debtSymbol}`, number(terms.premium)],
        ['Trigger', triggerLabel(terms.trigger, priceAsset)], ...riskRows(plan, terms.premium, terms.payout),
        ['Fund by', new Date(terms.deadline * 1000).toLocaleString()],
        ['Expiry', new Date(terms.expiry * 1000).toLocaleString()], ['Grace', '2 minutes']],
      `${health ? healthNotice : 'Blend and guard prices may diverge.'} If Blend has already started a liquidation auction, the payout is all or nothing: it is sent only when it is large enough to restore health above 1, otherwise nothing is repaid. Deposit the premium next. Protection requires a separate provider and does not guarantee liquidation prevention.`,
      (w, owner) => createPolicy(w, owner, terms, activeMarket), 'Vault created. Open the newest policy below to deposit your premium.');
    });
  if (activeMarket.proven === false)
    form.before(el('p', 'No repayment has been recorded on this market yet.', 'market-warning'));
}

function adjust(action, suggested) {
  const repay = action === 'repayUsdc';
  const symbol = repay ? activeMarket.debtSymbol : activeMarket.collateralSymbol;
  const title = repay ? `Repay ${symbol}` : `Add ${symbol}`;
  const { funds, position } = snapshot;
  const limit = repay ? repaymentLimit(position.debtBalance, funds.debt ?? funds.usdc) : BigInt(funds.collateral);
  const message = repay
    ? `Debt: ${number(position.debtBalance)} ${symbol}. You can include up to 0.1% extra for interest, limited by your balance. Rounding can leave a small overpayment unrefunded.`
    : 'Use your own balance, not a protection vault.';
  const form = fields(title, message,
    [['amount', title, suggested ? number(suggested).replaceAll(',', '') : '1']], input => {
      const raw = amount(input.amount);
      if (raw > limit) throw Error(`Maximum available: ${number(limit)} ${symbol}.`);
      const note = repay ? 'Blend can take the full signed amount. It refunds excess only if the payment covers more debt shares than you owe. Check your remaining debt after repayment. ' : '';
      review(title, [[title, number(raw)]], note + 'Changes to your debt can invalidate offline approvals.',
        (w, owner) => rebalance(w, owner, action, raw, activeMarket));
    });
  if (repay && limit > BigInt(position.debtBalance)) {
    form.append(button(`Fill ${number(limit)} ${symbol} including interest buffer`, () => {
      form.elements.namedItem('amount').value = number(limit).replaceAll(',', '');
    }));
  }
}

function browse(filter) {
  $('filter').value = filter;
  renderVaults(snapshot);
  $('vaults').scrollIntoView();
}

function request() {
  if (!signer) return account();
  if (!snapshot?.funds) return refresh();
  if (BigInt(snapshot.position.debtBalance)) requestPolicy();
  else loan();
}

function grant() {
  if (!activeMarket.faucet) return window.open('https://testnet.blend.capital', '_blank', 'noopener');
  review('Claim testnet assets', [['Receive XLM', '50'], ['Receive Blend USDC', '5']],
    'One grant per address. These tokens have no monetary value.', (w, owner) => claim(w, owner, activeMarket));
}

function guide(context, reports) {
  $('guide').hidden = context.provider;
  if (context.provider) return;
  const [step, message, label, action, row] = nextStep(context, reports);
  text('guideTitle', step === steps.length ? 'First loan · setup complete' : `First loan · ${step + 1} of ${steps.length}`);
  text('guideText', message);
  $('steps').replaceChildren(...steps.map((name, i) => {
    const item = el('li', name, i < step ? 'done' : '');
    if (i === step) item.setAttribute('aria-current', 'step');
    return item;
  }));
  const next = $('next');
  next.textContent = label;
  next.onclick = action === 'blendFaucet' ?
    () => window.open('https://testnet.blend.capital', '_blank', 'noopener') :
    action === 'switchMarket' ? () => selectMarket(row.id) :
      { account, refresh, grant, loan, requestPolicy,
        inspect: () => inspect(row, context), monitor: () => $('monitor').scrollIntoView() }[action];
}

function actions({ provider, funds, position }) {
  const buttons = [];
  if (!signer && provider) buttons.push(button('Get started', account, 'primary'));
  if (signer && funds?.canClaim && !funds.claimed && funds.stocked) buttons.push(button('Claim testnet assets', grant, 'primary'));
  if (signer && funds && !funds.canClaim && !BigInt(position.debtBalance)) {
    const faucet = link(`Get testnet ${activeMarket.collateralSymbol} from Blend's faucet ↗`, 'https://testnet.blend.capital');
    faucet.className = 'primary action-link';
    buttons.push(faucet);
  }
  if (!provider && funds) {
    const mismatch = marketMismatch(position);
    if (mismatch) {
      const target = collateralMarket(position);
      if (target) {
        const index = markets.findIndex(item => item.id === target.id);
        document.querySelectorAll('#market-picker button')[index]?.classList.add('market-suggested');
      }
      buttons.push(target ? button(`Switch to ${target.name}`, () => selectMarket(target.id), 'primary') :
        button('Open loan', loan, 'primary'));
    } else {
      buttons.push(!BigInt(position.debtBalance) ? button('Open loan', loan, 'primary') :
        button('Request protection', requestPolicy, 'primary'));
      buttons.push(button(`Add ${activeMarket.collateralSymbol}`, () => adjust('addCollateral')));
      if (BigInt(position.debtBalance)) buttons.push(button(`Repay ${activeMarket.debtSymbol}`, () => adjust('repayUsdc')));
    }
  }
  $('actions').replaceChildren(...buttons);
}

async function policies(owner) {
  const rows = [];
  const marketParams = new URLSearchParams({ market: activeMarket.id, account: owner });
  // The account's own vaults are read in full, so its totals never depend on paging.
  const mine = await api(`policies?${marketParams}`);
  let next, incomplete = !mine.complete || mine.policies.some(row => row.unavailable);
  rows.push(...mine.policies.filter(row => !row.unavailable));
  const seen = new Set(rows.map(row => String(row.index)));
  for (let i = 0; i < pages; i++) {
    const query = new URLSearchParams({ market: activeMarket.id });
    if (next) query.set('before', next);
    const page = await api(`policies?${query}`);
    for (const row of page.policies) {
      if (row.unavailable) incomplete = true;
      else if (!seen.has(String(row.index))) rows.push(row);
    }
    next = page.next;
    if (!next) break;
  }
  rows.sort((a, b) => Number(BigInt(b.index) - BigInt(a.index)));
  return { rows, next, partial: incomplete, more: Boolean(next) };
}

async function refresh() {
  stopMonitoring?.();
  const id = ++generation;
  const owner = address(), provider = providerMode();
  const demo = !signer && !watched;
  document.querySelector('main').classList.toggle('demo', demo);
  snapshot = null;
  text('headline', provider ? 'Reading vaults…' : 'Reading Blend…');
  document.querySelectorAll('nav a').forEach(a => {
    if (a.hash === (provider ? '#provider' : '#borrower')) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  text('account', short(owner));
  text('connect', signer ? 'My passkey' : 'Connect passkey');
  text('mode', signer ? 'Your passkey is connected.' :
    `You are viewing a ${watched ? 'public' : 'published'} account. Connect a passkey to manage your own position.`);
  $('available').hidden = !signer && !provider;
  text('available', 'Reading Stellar…');
  marketPicker();
  text('ledger', 'Refreshing…');
  $('refresh').disabled = true;
  $('alert').hidden = $('more').hidden = true;
  $('planner').hidden = provider;
  $('actions').replaceChildren();
  $('list').replaceChildren();
  text('summary', 'Reading vaults…');
  text('plan', '');
  document.querySelector('main').classList.add('loading');
  history();
  try {
    const query = new URLSearchParams({ address: owner, market: activeMarket.id });
    const [position, vaults, funds] = await Promise.all([
      api(`position?${query}`), policies(owner), signer || provider ? api(`wallet?${query}`).catch(() => null) : null,
    ]);
    if (id !== generation) return;
    if (position.address !== owner || position.network !== 'testnet' || (funds && funds.address !== owner)) throw Error('Unexpected account.');
    snapshot = { ...vaults, position, funds, address: owner, provider, signer, wallet, review, account, refresh };
    const showAvailable = Boolean(funds || signer || provider);
    $('available').hidden = !showAvailable;
    if (showAvailable) text('available', funds ?
      `${balanceAmount(funds.collateral)} ${activeMarket.collateralSymbol} · ${balanceAmount(funds.debt ?? funds.usdc)} ${activeMarket.debtSymbol} available${!funds.canClaim ? ' · No market faucet' : !funds.claimed && !funds.stocked ? ' · Faucet empty' : ''}` :
      'Balance unavailable. Refresh to retry.');
    renderOverview(snapshot, { request, loan, browse, switchMarket: selectMarket });
    if (demo) text('headline', 'Connect a passkey to manage your own loan');
    actions(snapshot);
    renderVaults(snapshot);
    guide(snapshot);
    stopMonitoring = monitor(snapshot, inspect, reports => guide(snapshot, reports));
    $('more').hidden = !vaults.next;
    document.querySelector('main').classList.remove('loading');
  } catch (e) {
    if (id !== generation) return;
    text('ledger', 'Unavailable');
    text('headline', 'Couldn’t load this account');
    $('available').hidden = false;
    text('available', 'No snapshot');
    text('alert', `${e.message} Check the address or refresh.`);
    $('alert').hidden = false;
    text('summary', 'Vaults unavailable.');
  } finally {
    if (id === generation) $('refresh').disabled = false;
  }
}

$('stress').onsubmit = event => {
  event.preventDefault();
  if (!snapshot) return;
  const { position } = snapshot;
  const { decimals } = position;
  try {
    const { drop, target, payout } = Object.fromEntries(new FormData(event.target));
    const plan = snapshotPlan(position, {
      dropBps: BigInt(Math.round(+drop * 100)),
      targetBps: BigInt(Math.round(+target * 10000)), payout: amount(payout, true),
    });
    if (!plan) return text('plan', `A Blend loan with ${position.collateralSymbol} collateral and ${position.debtSymbol} debt is required.`);
    text('plan', `Ledger ${position.ledgers[1]} · At a ${drop}% drop ($${number(plan.stressedBlendPrice, decimals, decimals)} per ${position.collateralSymbol}): health ${number(plan.stressedHealth, decimals, 4)} → ${number(plan.afterHealth, decimals, 4)} after ${number(plan.payout)} ${position.debtSymbol}. To reach ${target} without a payout, either repay ${number(plan.repayUsdc)} ${position.debtSymbol} or add ${number(plan.addCollateral)} ${position.collateralSymbol}.`);
    if (signer) for (const [key, label] of [['repayUsdc', 'Review repayment'], ['addCollateral', 'Review top-up']]) {
      if (plan[key] > 0n) $('plan').append(button(label, () => adjust(key, plan[key])));
    }
  } catch (e) {
    text('plan', e.message);
  }
};
$('stress').oninput = () => text('plan', '');
$('filter').onchange = () => { if (snapshot) renderVaults(snapshot); };
$('more').onclick = () => { pages += 2; refresh(); };
$('connect').onclick = account;
$('account').onclick = lookup;
$('refresh').onclick = refresh;
marketPicker();
{
  const url = new URL(location.href);
  url.searchParams.set('market', activeMarket.id);
  window.history.replaceState(null, '', url);
}
window.addEventListener('popstate', () => {
  const market = marketById(new URL(location.href).searchParams.get('market'));
  if (market) { activeMarket = market; marketPicker(); refresh(); }
});
let role;
function onRoute() {
  // In-page links such as #monitor keep the current view.
  if (role === providerMode()) return;
  role = providerMode();
  $('filter').value = role ? 'all' : 'owner';
  refresh();
}
window.addEventListener('hashchange', onRoute);
// A passkey used on this device stays connected across visits, with no prompt.
userWallet().connect().then(restored => { signer = restored; }, () => {}).finally(onRoute);
