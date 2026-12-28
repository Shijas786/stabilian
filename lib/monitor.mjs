import { get, put, BlobPreconditionFailedError } from '@vercel/blob';
import { observe } from './alerts.mjs';

const path = vault => `watches/${vault}.json`;
const options = () => ({ access: 'private', abortSignal: AbortSignal.timeout(4000) });

async function read(vault) {
  const result = await get(path(vault), { ...options(), useCache: false });
  if (!result) return { data: {} };
  return { data: await new Response(result.stream).json(), etag: result.blob.etag };
}

export async function update(vault, change, load = read, save = put) {
  for (let attempt = 0; ; attempt++) {
    const { data, etag } = await load(vault);
    const next = change(data);
    if (!next) return;
    try {
      await save(path(vault), JSON.stringify(next), {
        ...options(), allowOverwrite: Boolean(etag), ifMatch: etag, ttlDays: 14,
        contentType: 'application/json', addRandomSuffix: false,
      });
      return next;
    } catch (error) {
      if (attempt >= 2 || !(error instanceof BlobPreconditionFailedError ||
          (!etag && /already exists/i.test(error.message)))) throw error;
    }
  }
}

export async function status(vault) {
  const { data } = await read(vault);
  return data.report ?? null;
}

export async function record({ vault, index }, result, at) {
  let recipients;
  const stored = await update(vault, data => {
    const report = observe(data.report, result, at);
    if (report === data.report) return;
    recipients = data.report?.code !== report.code ? data.chats ?? [] : [];
    return { ...data, index, report, chats: report.closed ? [] : data.chats };
  });
  if (stored && recipients.length) return { report: stored.report, recipients };
}
