import { createHmac, timingSafeEqual } from 'node:crypto';
import { StrKey } from '@stellar/stellar-sdk';
import { reasons, signal } from './alerts.mjs';
import { update } from './monitor.mjs';
import { list } from '@vercel/blob';
import { validateVault } from './sponsor.mjs';
import { view } from '../scripts/stellar.mjs';

export function botName() {
  const { TELEGRAM_BOT_TOKEN, TELEGRAM_USERNAME } = process.env;
  return TELEGRAM_BOT_TOKEN && /^[a-zA-Z0-9_]{2,29}bot$/i.test(TELEGRAM_USERNAME) ? TELEGRAM_USERNAME : null;
}

export function webhookSecret() {
  return createHmac('sha256', process.env.TELEGRAM_BOT_TOKEN).update('stabilian-telegram-v1').digest('hex');
}

export function authenticated(request) {
  if (!botName()) return false;
  const header = Buffer.from(request.headers.get('x-telegram-bot-api-secret-token') ?? '');
  const expected = Buffer.from(webhookSecret());
  return header.length === expected.length && timingSafeEqual(header, expected);
}

export async function telegram(method, body) {
  try {
    const response = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(4000),
    });
    const data = await response.json();
    if (response.ok && data.ok) return data.result;
  } catch {}
  throw Error('Telegram request failed');
}

const explorer = 'https://stellar.expert/explorer/testnet';
function message(vault, report, text) {
  const hash = report?.events[0]?.hash;
  const url = /^[a-f0-9]{64}$/.test(hash) ? `tx/${hash}` : `contract/${vault}`;
  return `Stabilian · Stellar testnet\n${text}\n${explorer}/${url}` +
    (report?.closed ? '' : `\n\nTo unsubscribe, send:\n/stop ${vault}`);
}

function send(chat_id, text) {
  return telegram('sendMessage', { chat_id, text, link_preview_options: { is_disabled: true } });
}

export async function notify(vault, change, deliver = send, pause = 1100) {
  if (!change || !botName()) return;
  const { report, recipients } = change;
  if (['submitted', 'returning', 'grace'].includes(report.code)) return;
  const text = message(vault, report, reasons[report.code]);
  // Telegram allows about 30 messages a second across all chats.
  for (let i = 0; i < recipients.length; i += 25) {
    if (i) await new Promise(resolve => setTimeout(resolve, pause));
    await Promise.allSettled(recipients.slice(i, i + 25).map(id => deliver(id, text)));
  }
}

async function activeVault(vault) {
  await validateVault(vault);
  const { status, terms } = await view(vault, 'get');
  return status[0] === 'Active' && Number(terms.expires_at + terms.expiry_grace_period) >= Date.now()/1000;
}

async function* paginate() {
  let cursor;
  do {
    const page = await list({ prefix: 'watches/', cursor, limit: 100 }).catch(() => ({ blobs: [] }));
    for (const blob of page.blobs ?? []) yield blob;
    cursor = page.hasMore ? page.cursor : null;
  } while (cursor);
}

export async function command({ message: incoming }, write = update, reply = send, verify = activeVault, scan = paginate) {
  const { chat, from, text } = incoming ?? {};
  if (chat?.type !== 'private' || !Number.isSafeInteger(chat.id) || chat.id <= 0 ||
      chat.id !== from?.id || from.is_bot) return;
  const match = /^\/(start|stop)(?:@[a-zA-Z0-9_]{2,29}[bB][oO][tT])?(?: (C[A-Z2-7]{55}))?$/.exec(text);
  if (!match || (match[1] === 'start' && !match[2]) || (match[2] && !StrKey.isValidContract(match[2]))) {
    return reply(chat.id, 'Open Worker & alerts on your Stabilian dashboard and choose Telegram on a monitored policy. Never send keys or passkeys.\nhttps://stabilian.vercel.app/position.html#monitor');
  }
  const [, action, vault] = match;
  if (action === 'stop' && !vault) {
    let stopped = 0;
    for await (const blob of scan()) {
      const key = /^watches\/(C[A-Z2-7]{55})\.json$/.exec(blob.pathname)?.[1];
      if (!key) continue;
      const saved = await write(key, data => {
        const chats = data.chats ?? [];
        if (!chats.includes(chat.id)) return;
        stopped += 1;
        return { ...data, chats: chats.filter(id => id !== chat.id) };
      }).catch(() => null);
    }
    return reply(chat.id, stopped ? `Alerts off for ${stopped} vault${stopped === 1 ? '' : 's'}.` :
      'You have no alerts on. Choose Telegram on a monitored policy to start them.');
  }
  let response, active = false;
  if (action === 'start') {
    try {
      active = await verify(vault);
    } catch {
      return reply(chat.id, 'Could not verify this vault. Check the policy and try again.');
    }
  }
  await write(vault, data => {
    const { report, chats = [] } = data;
    if (action === 'stop') {
      response = `Alerts off for ${vault}.`;
      if (!chats.includes(chat.id)) return;
      return { ...data, chats: chats.filter(id => id !== chat.id) };
    }
    if (!active && !report?.closed) {
      response = 'This vault is not active. Check its status on the dashboard.';
      return;
    }
    const current = signal(report, Math.floor(Date.now() / 1000));
    if (report?.closed) {
      response = message(vault, report, current);
      return;
    }
    response = message(vault, report, report ? `Alerts on. ${current}` :
      'Alerts on. Nothing to do yet — once the borrower enables offline repayment on the dashboard, this chat gets every warning, payout and refund.');
    if (chats.includes(chat.id)) return;
    if (chats.length >= 100) {
      response = 'This policy has reached its alert limit. Follow it on the dashboard instead.';
      return;
    }
    return { ...data, chats: [...chats, chat.id] };
  });
  return reply(chat.id, response);
}
