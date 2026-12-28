const dialog = document.querySelector('dialog');
const lookup = document.querySelector('#lookup');
const input = document.querySelector('#account');
const report = document.querySelector('#report');
const borrower = 'GBNVIBHIL4ZTRDO43C426PMM45U2ARZCGHYHZPNVSMGD3M4LON5YDEFS';
if (new URLSearchParams(location.search).has('fund')) {
  const funding = document.querySelector('#funding');
  funding.showModal();
  funding.onclose = () => history.replaceState(null, '', '/');
  import('./funding.js').catch(() => {
    document.querySelector('#notice').textContent = 'Unable to load funding. Refresh to try again.';
  });
}
const value = (n, digits = 7) => n == null ? '—' :
  (Number(n) / 10 ** digits).toLocaleString('en-US', { maximumFractionDigits: 7 });
let pending;
function clear() {
  pending?.abort();
  report.replaceChildren();
}
input.oninput = clear;
document.querySelector('.position').onclick = () => {
  dialog.showModal();
  if (!input.value) input.value = borrower;
  if (input.checkValidity()) lookup.requestSubmit();
};
document.querySelector('#published').onclick = () => {
  input.value = borrower;
  lookup.requestSubmit();
};
lookup.onsubmit = async event => {
  event.preventDefault();
  clear();
  const controller = pending = new AbortController();
  const address = input.value;
  report.textContent = 'Reading Blend…';
  try {
    const response = await fetch(`/api/position?address=${address}`, { signal: controller.signal });
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (controller.signal.aborted) return;
    const list = document.createElement('dl');
    for (const [label, amount] of [
      ['Collateral · XLM', value(data.xlmCollateral)],
      ['Borrowed · USDC', value(data.usdcDebt)],
      ['Health factor', value(data.healthFactor, data.decimals)],
      ['Blend liquidation threshold · USD', value(data.xlmThreshold, data.decimals)],
      ['Protection feed · XLM/USD', data.market ? value(data.market.price) : 'Unavailable'],
    ]) {
      const term = document.createElement('dt');
      const definition = document.createElement('dd');
      term.textContent = label;
      definition.textContent = amount;
      list.append(term, definition);
    }
    report.replaceChildren(`${address === borrower ? 'Published borrower · ' : ''}Ledger ${data.ledgers[1]}`, list,
      'Blend sets liquidation risk. The separate protection feed determines when a policy can pay.');
  } catch {
    if (!controller.signal.aborted) report.textContent = 'Could not read this position. Check the address and retry.';
  }
};
