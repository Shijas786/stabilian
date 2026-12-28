import deployment from '../deployment.json' with { type: 'json' };
import { number, price, phase, totals } from './portfolio.mjs';

const $ = id => document.getElementById(id);
const text = (id, value) => { $(id).textContent = value; };
const count = (n, label) => `${n} ${label}${n === 1 ? '' : 's'}`;
const tabs = [...document.querySelectorAll('.jump')];
let index = 0, timer;

function showScene(next) {
  index = next;
  tabs.forEach((tab, i) => {
    $(`p${i}`).classList.toggle('on', i === index);
    if (i === index) tab.setAttribute('aria-current', 'step');
    else tab.removeAttribute('aria-current');
  });
}

function cycle(play) {
  clearInterval(timer);
  timer = play ? setInterval(() => showScene((index + 1) % tabs.length), 6000) : null;
  tabs.forEach(tab => tab.classList.toggle('running', play));
  text('play', play ? 'Ⅱ' : '▶');
  $('play').setAttribute('aria-label', play ? 'Pause metrics' : 'Cycle through metrics');
  $('play').setAttribute('aria-pressed', String(play));
  document.querySelector('.circuit').classList.toggle('running', play);
}

export function startOverview() {
  tabs.forEach((tab, i) => tab.onclick = () => { cycle(false); showScene(i); });
  $('play').onclick = () => cycle(!timer);
  showScene(0);
  cycle(false);
  $('threads').innerHTML = Array.from({ length: 56 }, (_, i) =>
    `<path d="M-20 ${15 + 3 * i} C80 ${228 - 2 * i} 150 ${210 + i} 280 175 S470 ${-110 + 6 * i} 580 ${124 - 1.8 * i}"/>`).join('');
  $('ticks').innerHTML = Array.from({ length: 81 }, (_, k) =>
    `<path class="${k % 8 ? '' : 'major'}" d="M180 3v${k % 8 ? 16 : 23}" stroke-width="3.3" transform="rotate(${-90 + 180 * k / 80} 180 163)"/>`).join('');
  $('dots').innerHTML = '<i></i>'.repeat(24);
}

export function renderOverview({ position: p, rows, address, provider, partial, funds }) {
  const { mine, active, covered, locked, premium, repaid } = totals(rows, address, provider, +p.timestamp);
  const open = rows.filter(r => phase(r, +p.timestamp) === 'Open' && r.state.terms.borrower !== address);
  const denominator = provider ? funds && BigInt(funds.usdc) + locked : BigInt(p.usdcDebt);
  const ratio = denominator ? Math.min(1, Number(provider ? locked : covered) / Number(denominator)) : 0;
  const percent = Math.floor(ratio * 1000) / 10;
  const blend = p.reserves.find(row => row.asset === deployment.xlm)?.price;
  const buffer = blend && p.xlmThreshold != null ?
    Math.floor((1 - Number(p.xlmThreshold) / Number(blend)) * 1000) / 10 : null;
  const health = p.healthFactor == null ? null : Number(p.healthFactor) / 10 ** p.decimals;
  const label = !provider && p.liquidatable ? 'At risk' : partial ? 'Partial data' : provider ? 'Provider' :
    !BigInt(p.usdcDebt) ? 'No USDC debt' : !active.length ? 'Uncovered' : ratio < 1 ? 'Partial cover' : 'Funded';
  text('status', label);
  $('status').classList.toggle('warn', partial || !provider && (p.liquidatable || (BigInt(p.usdcDebt) > 0n && !active.length)));
  $('hf').closest('.tile').classList.toggle('risk', !provider && p.liquidatable);
  text('ledger', `Ledger ${p.ledgers[1]}`);
  text('gaugeTitle', provider ? 'USDC committed' : 'Debt covered');
  tabs[0].firstChild.nodeValue = provider ? 'Capital' : 'Coverage';
  document.querySelector('.gaugeLabel .number').textContent = denominator == null ? '—' : `${percent}%`;
  const angle = Math.PI * ratio;
  $('dot').setAttribute('cx', 180 - Math.cos(angle) * 129);
  $('dot').setAttribute('cy', 163 - Math.sin(angle) * 129);
  [...$('ticks').children].forEach((tick, i) => tick.classList.toggle('lit', i < ratio * 81));
  text('price', price(p.market?.price));
  text('freshness', p.market ? `Latest feed update · ${new Date(+p.market.timestamp * 1000).toLocaleString()}` : 'Price unavailable');
  text('threshold', price(p.xlmThreshold, p.decimals));
  text('blendPrice', price(blend, p.decimals));
  text('receipt', `${number(repaid)} USDC repaid · ${partial ? 'loaded' : 'all'} policies`);
  text('caplabel', provider ? 'Locked in vaults' : 'Active payout limit');
  text('locked', number(provider ? locked : covered));
  text('triggerLabel', active.length === 1 ? 'Policy trigger' : 'Protection feed');
  text('trigger', price(active.length === 1 ? active[0].state.terms.trigger_price : p.market?.price));
  text('leftLabel', provider ? 'Premiums' : 'Blend debt');
  text('rightLabel', provider ? 'Repaid' : 'Health factor');
  text('debt', number(provider ? premium : p.usdcDebt, 7, 3));
  text('hf', provider ? number(repaid, 7, 3) : number(p.healthFactor, p.decimals, 4));
  text('hfsub', provider ? 'USDC to Blend' : p.liquidatable ? 'Liquidatable' : health == null ? 'Not applicable' : 'Below 1 = at risk');
  text('debtsub', provider ? 'USDC received' : 'USDC borrowed');
  $('meter').parentElement.hidden = $('dots').hidden = provider;
  $('premiumCount').hidden = $('payoutCount').hidden = !provider;
  text('premiumCount', `${count(mine.length, 'vault')} funded`);
  text('payoutCount', count(mine.filter(row => BigInt(row.state.repaid) > 0n).length, 'payout'));
  $('meter').style.width = `${percent}%`;
  const strength = Math.min(1, (health ?? 0) / 2);
  [...$('dots').children].forEach((dot, i) => dot.classList.toggle('hit', i < strength * 24));
  text('liquidation', provider ? count(active.length, 'active vault') : `Liquidation · ${price(p.xlmThreshold, p.decimals)}`);
  text('collateral', provider ? count(open.length, 'open request') : `${number(p.xlmCollateral, 7, 3)} XLM collateral`);
  text('buffer', `${buffer != null && buffer >= 0 ? `XLM can fall about ${buffer}% on Blend before the threshold. ` : ''}Blend price: ${price(blend, p.decimals)}. Protection feed: ${price(p.market?.price)}. These can diverge. A payout may not arrive before liquidation.`);
  text('headline', provider ? 'Fund a request' : p.liquidatable ? 'Below the liquidation threshold' :
    !BigInt(p.usdcDebt) ? 'Open a Blend position' : active.length ? 'Protection funded' : 'Protect this position');
  text('explain', provider ? 'Earn the premium upfront. The full amount you lock can go to the borrower’s Blend debt.' :
    active.length ? 'Review each vault to enable offline repayment. Debt changes can invalidate an approval.' :
    !BigInt(p.usdcDebt) ? 'Supply XLM and borrow USDC before requesting protection.' :
    'Choose a price trigger and pay a premium. Protection begins only when a provider locks the payout.');
}
