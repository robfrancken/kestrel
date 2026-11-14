import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

// A child's output, line by line (cloud tunnels plan §3.4.1): the share tunnels and the cloud tunnel supervisor read
// their tools' stdout and stderr through this.

/**
 * Hands each line of `stream` to `onLine`, split on `\r?\n` and cut to `maxLine` characters. The partial line waiting
 * for its end keeps only its last `maxLine` characters, so a tool that never writes a newline can't grow it; whatever
 * is left at the stream's end is the last line.
 */
export function readLines(stream: Readable | null, onLine: (line: string) => void, maxLine: number): void {
  if (stream === null) return;
  const decoder = new StringDecoder('utf8');
  let pending = '';
  stream.on('data', (chunk: Buffer | string) => {
    pending += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    const lines = pending.split(/\r?\n/);
    pending = (lines.pop() ?? '').slice(-maxLine);
    for (const line of lines) onLine(line.slice(0, maxLine));
  });
  stream.on('end', () => {
    pending += decoder.end();
    if (pending !== '') onLine(pending.slice(0, maxLine));
    pending = '';
  });
}

/** `text`'s lines, split at every line ending (`\r\n`, `\n`, a lone `\r`, U+2028, U+2029): no line keeps one. */
export const splitLines = (text: string): string[] => text.split(/\r\n|[\n\r\u2028\u2029]/);

/**
 * `line` up to a `#` comment that starts it or follows whitespace. A linear search: a `(^|\s)#.*$` replace retries at
 * every `#` and runs to the line's end each time on a line it can't match (security review of the monitor applet).
 */
export function withoutHashComment(line: string): string {
  const at = line.search(/(?:^|\s)#/);
  return at < 0 ? line : line.slice(0, at);
}
