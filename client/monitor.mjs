import { $, api, button, el, explorer, link, show } from './dialog.mjs';
import { date, phase, short, totals } from './portfolio.mjs';
import { reasons, signal } from '../lib/alerts.mjs';

function providerMessage(code, message) {
  if (code === 'paid') return "The vault repaid the borrower's Blend debt.";
  if (code === 'refunded') return 'Your unused payout was returned to you.';
  return message?.replace(/\byour debt\b/gi, "the borrower's Blend debt")
    .replace(/\byour loan\b/gi, "the borrower's loan");
}

function reportView(row, data, providerView = false) {
  const { address: vault } = row;
  const box = el('div', '', 'report');
  if (!data || data.vault !== vault) {
    box.append(el('strong', 'Worker status unavailable. Check Blend manually now.', 'urgent'));
    return box;
  }
  const { report, now, bot } = data;
  const text = providerView ? providerMessage(report.code, signal(report, now)) : signal(report, now);
  const urgent = !report?.closed && (!report || now - report.attempt > 120 ||
    ['near', 'unavailable', 'failed', 'refundFailed', 'lapsed', 'ineligible'].includes(report.code));
  box.append(el('strong', text, urgent ? 'urgent' : ''));
  if (!report?.closed && bot && ['Active', 'In grace'].includes(phase(row, now))) {
    const opt = el('div');
    opt.append(link('Get private Telegram alerts ↗', `https://t.me/${bot}?start=${vault}`),
      el('small', 'Tap Start in Telegram. Use the stop command in the confirmation to unsubscribe.'));
    box.append(opt);
  }
  if (!report) return box;
  box.append(el('small', `Last successful check · ${report.checked ? date(report.checked) : 'None yet'}`));
  const history = el('details');
  history.append(el('summary', `Alert history (${report.events.length})`));
  for (const { code, at, hash } of report.events) {
    const line = el('p');
    line.append(el('small', date(at)), el('span', `${providerView ? providerMessage(code, reasons[code]) : reasons[code]} `));
    if (/^[a-f0-9]{64}$/.test(hash)) line.append(link('Transaction ↗', `${explorer}/tx/${hash}`));
    history.append(line);
  }
  box.append(history);
  return box;
}

async function load(row) {
  return api(`monitor?vault=${row.address}`).catch(() => null);
}

export async function reportDialog(row, providerView = false) {
  const data = await load(row);
  show(`Worker · policy #${row.index}`, link('View vault ↗', `${explorer}/contract/${row.address}`),
    reportView(row, data, providerView));
}

export function monitor(context, inspect, onChange) {
  const { rows, address, provider, position } = context;
  const { mine } = totals(rows, address, provider, +position.timestamp);
  const active = mine.filter(r => r.state.status[0] === 'Active');
  const recent = mine.filter(r => ['Triggered', 'Expired'].includes(r.state.status[0])).slice(0, 3);
  const reports = new Map();
  let timer, stopped = false;
  $('monitor').hidden = false;
  $('reports').replaceChildren();
  for (const row of [...active, ...recent]) {
    const item = el('article');
    const head = el('div', '', 'row');
    const content = el('div', 'Checking worker…');
    head.append(link(`#${row.index} · ${short(row.address)} ↗`, `${explorer}/contract/${row.address}`),
      button('Policy details', () => inspect(row, context)));
    item.append(head, content);
    $('reports').append(item);
    reports.set(row, { content, item });
  }
  async function poll() {
    if (stopped) return;
    await Promise.all([...reports].map(async ([row, entry]) => {
      if (entry.data?.report?.closed) return;
      const data = await load(row);
      if (stopped) return;
      const open = entry.content.querySelector('details')?.open;
      entry.item.hidden = Boolean(data && !data.report && !active.includes(row));
      entry.data = data;
      entry.content.replaceChildren(reportView(row, data, provider));
      const history = entry.content.querySelector('details');
      if (history && open) history.open = true;
    }));
    if (stopped) return;
    $('emptyReports').hidden = [...reports.values()].some(entry => !entry.item.hidden);
    onChange(reports);
    if ([...reports].some(([r, entry]) => (active.includes(r) || entry.data?.report) &&
      !entry.data?.report?.closed)) timer = setTimeout(poll, 30000);
  }
  $('emptyReports').hidden = true;
  poll();
  return () => { stopped = true; clearTimeout(timer); };
}
