import { botName, telegram, webhookSecret } from '../lib/telegram.mjs';

const url = 'https://stabilian.vercel.app/api/telegram';
if (!botName() || (await telegram('getMe', {})).username !== botName()) throw Error('Check bot configuration');
const current = await telegram('getWebhookInfo', {});
if (current.url && current.url !== url) throw Error('Bot already linked elsewhere');
await telegram('setWebhook', { url, secret_token: webhookSecret(), allowed_updates: ['message'] });
if ((await telegram('getWebhookInfo', {})).url !== url) throw Error('Webhook not installed');
console.log(`@${botName()} linked to ${url}`);
