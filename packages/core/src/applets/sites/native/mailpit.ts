import { z } from 'zod';

import { inside, type NativeKind } from './config';

// Mailpit, the mail catcher (local sites Phase 3 plan §3.3, Q11): SMTP and its web UI both on 127.0.0.1, its messages
// in the instance's data folder, no version check. It never sees an MP_ variable: those open more listeners (POP3 on
// every interface, Prometheus) and send mail off the machine (relay, forwarding, webhooks). Its own UI opens in the
// system browser; the only thing {brand} reads from it is the unread count, over loopback, with a 1 s timeout, as a
// number or nothing.

export const mailpit: NativeKind = {
  kind: 'mailpit',
  standard: { port: 1025, uiPort: 8025 },
  init: () => null,
  config: () => [],
  run: (ctx) => [
    ctx.bin,
    '--smtp',
    `127.0.0.1:${ctx.port}`,
    '--listen',
    `127.0.0.1:${ctx.uiPort ?? mailpit.standard.uiPort}`,
    '--database',
    inside(ctx, ctx.data, 'mailpit.db'),
    '--disable-version-check',
  ],
  stop: () => null,
  env: (base) =>
    Object.fromEntries(Object.entries(base).filter(([key]) => !key.toUpperCase().startsWith('MP_'))),
};

/** A loopback GET: the egress gate's fetch, or a fake. */
export type LoopbackFetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

const UNREAD_TIMEOUT_MS = 1000;
/** Mailpit answers a one-message page in well under this; anything longer is read no further. */
const MAX_ANSWER_BYTES = 64 * 1024;
const UnreadSchema = z.object({ unread: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) });

async function boundedText(response: Response): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** `GET http://127.0.0.1:<ui>/api/v1/messages?limit=1`'s `unread`, or null for anything else. */
export async function mailpitUnread(fetch: LoopbackFetch, uiPort: number): Promise<number | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${uiPort}/api/v1/messages?limit=1`, {
      signal: AbortSignal.timeout(UNREAD_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const text = await boundedText(response);
    if (text === null) return null;
    const parsed = UnreadSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.unread : null;
  } catch {
    return null;
  }
}
