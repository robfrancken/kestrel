import { MAX_MESSAGE_BYTES } from './limits';

// NDJSON framing (WP 5.1 §3.3.1, §3.3.4): one UTF-8 JSON message per line. The decoder reads untrusted bytes, so it
// bounds a line before decoding it, refuses invalid UTF-8, and parses with a reviver that drops every `__proto__` key.
// After its first error it decodes nothing more: the peer is broken, and the caller ends the connection.

const NEWLINE = 0x0a;

export interface NdjsonDecoder {
  /** Feeds the next bytes read. */
  push(chunk: Uint8Array): void;
  /** The input ended: a last line without a newline is decoded too. */
  end(): void;
}

/** JSON.parse that never creates a `__proto__` own key, at any depth, so no later copy can set a prototype. */
const parseJson = (text: string): unknown =>
  JSON.parse(text, (key, value: unknown) => (key === '__proto__' ? undefined : value));

/** Joins a line's parts. One part, the common case, isn't copied. */
function joined(parts: readonly Uint8Array[], size: number): Uint8Array {
  if (parts.length === 1 && parts[0]) return parts[0];
  const line = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    line.set(part, at);
    at += part.length;
  }
  return line;
}

export function createNdjsonDecoder(
  onMessage: (value: unknown) => void,
  onError: (error: Error) => void,
  maxBytes: number = MAX_MESSAGE_BYTES,
): NdjsonDecoder {
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  let parts: Uint8Array[] = [];
  let size = 0;
  let failed = false;

  const fail = (error: Error): void => {
    failed = true;
    parts = [];
    onError(error);
  };

  const emit = (line: Uint8Array): void => {
    let text: string;
    try {
      text = utf8.decode(line);
    } catch {
      fail(new Error('A message is not valid UTF-8'));
      return;
    }
    if (text.trim() === '') return;
    let value: unknown;
    try {
      value = parseJson(text);
    } catch {
      fail(new Error('A message is not JSON'));
      return;
    }
    // A listener that throws mustn't escape push(), which runs in the input's data handler: it fails the decoder.
    try {
      onMessage(value);
    } catch (error) {
      fail(error instanceof Error ? error : new Error('A message listener failed'));
    }
  };

  return {
    push(chunk) {
      let start = 0;
      while (!failed && start < chunk.length) {
        const newline = chunk.indexOf(NEWLINE, start);
        const end = newline === -1 ? chunk.length : newline;
        size += end - start;
        if (size > maxBytes) {
          fail(new Error(`A message is over ${maxBytes} bytes`));
          return;
        }
        if (end > start) parts.push(chunk.subarray(start, end));
        if (newline === -1) return;
        const line = joined(parts, size);
        parts = [];
        size = 0;
        emit(line);
        start = newline + 1;
      }
    },
    end() {
      if (failed || size === 0) return;
      const line = joined(parts, size);
      parts = [];
      size = 0;
      emit(line);
    },
  };
}

/** One message as a line: JSON escapes every newline inside it. */
export function encodeNdjson(message: unknown): string {
  return `${JSON.stringify(message)}\n`;
}
