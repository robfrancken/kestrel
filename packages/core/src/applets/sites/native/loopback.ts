// What the core reads from a native service's own HTTP listener on 127.0.0.1 (Mailpit's unread count, an S3 service's
// buckets): through the egress gate's fetch for loopback, and never more of an answer than the caller expects.

/** A request to 127.0.0.1: the egress gate's fetch, or a fake. */
export type LoopbackFetch = (url: string, init: RequestInit & { signal: AbortSignal }) => Promise<Response>;

/** The answer's text, or null past `maxBytes`: the rest is never read. */
export async function boundedText(response: Response, maxBytes: number): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
