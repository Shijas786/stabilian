const metaEl = document.getElementById('meta');
const listEl = document.getElementById('attacks');
const marketEl = document.getElementById('market-label');

function shortHash(hash) {
  return `${hash.slice(0, 8)}…${hash.slice(-6)}`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function load() {
  try {
    const res = await fetch('/attacks.json');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    if (marketEl && data.marketId) marketEl.textContent = data.marketId;

    const count = data.attacks?.length ?? 0;
    const date = data.recordedAt ? new Date(data.recordedAt).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }) : '';

    metaEl.replaceChildren();
    const items = [
      ['Attacks refused', `${count} / ${count}`],
      ['Market', data.marketId || 'testnet-xlm'],
      ['Factory', shortHash(data.factory || '')],
      ['Recorded', date],
    ];
    for (const [label, value] of items) {
      const span = document.createElement('span');
      span.append(`${label}: `, el('b', '', value));
      metaEl.append(span);
    }

    listEl.replaceChildren();
    for (const [idx, attack] of (data.attacks || []).entries()) {
      const card = el('article', 'attack-card');

      const head = el('div', 'attack-head');
      head.append(
        el('h2', 'attack-title', `${idx + 1}. ${attack.name}`),
        el('span', 'attack-badge', 'Refused on-chain'),
      );

      const grid = el('div', 'attack-grid');

      const gainField = el('div', 'attack-field');
      gainField.append(
        el('span', 'attack-label', 'What an attacker would gain'),
        el('p', 'attack-value', attack.gain),
      );

      const refusalField = el('div', 'attack-field');
      refusalField.append(
        el('span', 'attack-label', 'Contract refusal'),
        el('div', 'attack-error', attack.error),
        el('p', 'attack-value', attack.explanation),
      );

      grid.append(gainField, refusalField);

      const foot = el('div', 'attack-foot');
      const callInfo = document.createElement('span');
      callInfo.append(el('code', '', `${attack.method}()`), ` · caller: ${attack.caller} · ledger ${attack.ledger}`);

      const link = el('a', 'attack-link', `Failed tx ${shortHash(attack.txHash)} ↗`);
      link.href = attack.explorerUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';

      foot.append(callInfo, link);
      card.append(head, grid, foot);
      listEl.append(card);
    }
  } catch (err) {
    metaEl.textContent = 'Could not load on-chain attack receipts.';
    console.error(err);
  }
}

load();
