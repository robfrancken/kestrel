// UTF-8 limits for what a deploy forwards and keeps: output events, failed tails, check details and errors.

/** A UTF-8 continuation byte (10xxxxxx): the middle of a character. */
export const isContinuation = (byte: number | undefined): boolean =>
  byte !== undefined && (byte & 0xc0) === 0x80;

/** The first `maxBytes` of `text` as UTF-8, cut before a character that wouldn't fit. */
export function cutUtf8(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && isContinuation(bytes[end])) end--;
  return bytes.subarray(0, end).toString('utf8');
}

/** The last `maxLines` lines of `text`, within its last `maxBytes` of UTF-8, starting on a whole character. */
export function tailUtf8(text: string, maxBytes: number, maxLines: number): string {
  const lines = text.split('\n');
  // A trailing newline ends the last line rather than starting an empty one.
  const keep = text.endsWith('\n') ? maxLines + 1 : maxLines;
  const bytes = Buffer.from(lines.slice(-keep).join('\n'), 'utf8');
  let start = Math.max(0, bytes.length - maxBytes);
  while (start < bytes.length && isContinuation(bytes[start])) start++;
  return bytes.subarray(start).toString('utf8');
}

/** `text` in pieces of at most `maxBytes` of UTF-8 each, split between characters. */
export function chunksUtf8(text: string, maxBytes: number): string[] {
  const chunks: string[] = [];
  for (let rest = text; rest !== '';) {
    const chunk = cutUtf8(rest, maxBytes);
    chunks.push(chunk);
    rest = rest.slice(chunk.length);
  }
  return chunks;
}
