import { suiteError } from '@suite/contracts';

// Server-sent events, as both AI providers stream their answers (WP 5.16, plan §3.1.4; the WHATWG event-stream
// format). Lines are split on the bytes, so a UTF-8 character split across chunks is decoded whole, and each cap is
// counted in bytes. Each cap ends the stream with IO_ERROR; ending the stream, for any reason, cancels the body.

/** The longest line read. */
export const SSE_LINE_MAX = 1024 * 1024;
/** The most data one event may gather over its `data` lines. */
export const SSE_EVENT_MAX = 1024 * 1024;
/** The most read from one stream in all, comments and pings included. */
export const SSE_STREAM_MAX = 8 * 1024 * 1024;

export interface SseEvent {
  /** The event's `event` line; null when it had none (OpenAI's `data:`-only stream). */
  event: string | null;
  data: string;
}

const LF = 0x0a;
const CR = 0x0d;

const tooLarge = (what: string) =>
  suiteError('IO_ERROR', `The AI provider sent ${what}, so its answer was stopped`);

/** The events of `body`, until it ends; an event the stream ends in the middle of is dropped, as the format says. */
export async function* parseSse(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<SseEvent, void, undefined> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const cancel = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener('abort', cancel, { once: true });
  /** The line being read, in pieces. */
  let pieces: Uint8Array[] = [];
  let pieceBytes = 0;
  let total = 0;
  /** The last line ended with CR: a LF straight after it belongs to the same line end. */
  let afterCr = false;
  let event: string | null = null;
  let data: string[] = [];
  let dataBytes = 0;

  /** The current line with `tail`, decoded; checks its length first. */
  const takeLine = (tail: Uint8Array): string => {
    if (pieceBytes + tail.byteLength > SSE_LINE_MAX) throw tooLarge('a line longer than 1 MiB');
    const line = pieces.length === 0 ? tail : Buffer.concat([...pieces, tail], pieceBytes + tail.byteLength);
    pieces = [];
    pieceBytes = 0;
    return decoder.decode(line);
  };

  /** One line's effect: the event it completes, or null. */
  const lineEvent = (line: string): SseEvent | null => {
    if (line === '') {
      const done = data.length > 0 ? { event, data: data.join('\n') } : null;
      event = null;
      data = [];
      dataBytes = 0;
      return done;
    }
    if (line.startsWith(':')) return null;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    const raw = colon === -1 ? '' : line.slice(colon + 1);
    const value = raw.startsWith(' ') ? raw.slice(1) : raw;
    if (field === 'event') event = value;
    else if (field === 'data') {
      dataBytes += Buffer.byteLength(value) + 1;
      if (dataBytes > SSE_EVENT_MAX) throw tooLarge('an event larger than 1 MiB');
      data.push(value);
    }
    return null;
  };

  let finished = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw suiteError('CANCELLED', 'The answer was cancelled');
      if (done) break;
      total += value.byteLength;
      if (total > SSE_STREAM_MAX) throw tooLarge('more than 8 MiB');
      let start = 0;
      for (let i = 0; i < value.byteLength; i++) {
        const byte = value[i];
        if (afterCr) {
          afterCr = false;
          if (byte === LF) {
            start = i + 1;
            continue;
          }
        }
        if (byte !== LF && byte !== CR) continue;
        afterCr = byte === CR;
        const completed = lineEvent(takeLine(value.subarray(start, i)));
        start = i + 1;
        if (completed !== null) yield completed;
        if (signal.aborted) throw suiteError('CANCELLED', 'The answer was cancelled');
      }
      const rest = value.subarray(start);
      if (pieceBytes + rest.byteLength > SSE_LINE_MAX) throw tooLarge('a line longer than 1 MiB');
      if (rest.byteLength > 0) {
        pieces.push(rest);
        pieceBytes += rest.byteLength;
      }
    }
    finished = true;
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!finished) cancel();
    else reader.releaseLock();
  }
}
