export const $ = id => document.getElementById(id);
export const explorer = 'https://stellar.expert/explorer/testnet';
const modal = document.querySelector('dialog');
let busy = false;
export function el(tag, text = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}
export function link(label, url) {
  const node = el('a', label);
  node.href = url;
  node.target = '_blank';
  node.rel = 'noopener';
  return node;
}
export function button(title, handler, style = 'secondary') {
  const node = el('button', title, style);
  node.type = 'button';
  node.onclick = handler;
  return node;
}
export function details(rows) {
  const list = el('dl');
  for (const [label, value] of rows) list.append(el('dt', label), el('dd', value));
  return list;
}
export function show(title, ...nodes) {
  $('title').textContent = title;
  $('body').replaceChildren(...nodes);
  $('notice').textContent = '';
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
}
export function close() {
  modal.close();
}
$('close').onclick = close;
modal.oncancel = e => { if (busy) e.preventDefault(); };

export function fields(title, message, entries, next, label = 'Review') {
  const form = el('form');
  for (const [name, caption, value, mode = 'decimal'] of entries) {
    const field = el('label', caption);
    const input = el('input');
    Object.assign(input, { name, value, inputMode: mode, required: true, autocomplete: 'off' });
    field.append(input);
    form.append(field);
  }
  form.append(el('button', label, 'primary'));
  form.onsubmit = event => {
    event.preventDefault();
    try {
      next(Object.fromEntries(new FormData(form)));
    } catch (e) {
      $('notice').textContent = e.message;
    }
  };
  show(title, el('p', message), form);
  return form;
}

export async function run(message, operation) {
  if (busy) return;
  busy = true;
  $('notice').textContent = message;
  $('body').inert = true;
  $('close').disabled = true;
  try {
    await operation();
  } catch (e) {
    $('notice').textContent = e.name === 'NotAllowedError' ? 'Passkey cancelled or unavailable.' :
      (e.message || 'Could not confirm. Refresh before retrying.').slice(0, 230);
  } finally {
    busy = false;
    $('body').inert = false;
    $('close').disabled = false;
  }
}

export async function api(path, payload) {
  let response = await fetch(`/api/${path}`, payload ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  } : { cache: 'no-store' });
  if (!payload && response.status === 502) {
    await new Promise(resolve => setTimeout(resolve, 750));
    response = await fetch(`/api/${path}`, { cache: 'no-store' });
  }
  if (response.status === 429) throw Error('Too many requests. Wait a minute before retrying.');
  const data = await response.json();
  if (!response.ok) throw Error(data.error ?? 'Could not read Stellar. Refresh and try again.');
  return data;
}
