import { StringDecoder } from 'node:string_decoder';

import { CodeRunEventSchema, type CodeRunEvent } from '@suite/contracts';

// Run-code design §3.4: a run's stdout and stderr, split into lines. A stdout line that starts with
// `\x1e<marker>\x1f` carries one JSON event; everything else (other lines, a bad body, an event the schema rejects,
// every stderr line) is raw output of its stream, with its newline. The parser never throws.

export interface StreamParser {
  push(stream: 'stdout' | 'stderr', chunk: Buffer): void;
  /** Flushes the lines that never got their newline. */
  end(): void;
}

const NEWLINE = 0x0a;
const DEFAULT_MAX_LINE_BYTES = 4 * 1024 * 1024;

interface LineState {
  parts: Buffer[];
  size: number;
  /** The current line went over the limit: the rest of it streams as raw output until its newline. */
  overlong: boolean;
  /** Keeps a multi-byte character whole across the pieces of an overlong line. */
  decoder: StringDecoder;
}

export function createStreamParser(
  marker: string,
  sink: (event: CodeRunEvent) => void,
  opts: { maxLineBytes?: number } = {},
): StreamParser {
  const maxLineBytes = opts.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
  const prefix = Buffer.from(`\x1e${marker}\x1f`, 'utf8');
  const states = {
    stdout: { parts: [], size: 0, overlong: false, decoder: new StringDecoder('utf8') } as LineState,
    stderr: { parts: [], size: 0, overlong: false, decoder: new StringDecoder('utf8') } as LineState,
  };

  const output = (stream: 'stdout' | 'stderr', text: string): void => {
    if (text !== '') sink({ type: 'output', stream, text });
  };

  /** The event a framed line carries, or null when it isn't one. */
  const framed = (line: Buffer): CodeRunEvent | null => {
    if (line.length < prefix.length || !line.subarray(0, prefix.length).equals(prefix)) return null;
    let body = line.subarray(prefix.length);
    if (body.at(-1) === 0x0d) body = body.subarray(0, -1);
    try {
      const parsed = CodeRunEventSchema.safeParse(JSON.parse(body.toString('utf8')));
      return parsed.success ? (parsed.data as CodeRunEvent) : null;
    } catch {
      return null;
    }
  };

  const take = (state: LineState): Buffer => {
    const bytes = state.parts.length === 1 ? (state.parts[0] as Buffer) : Buffer.concat(state.parts);
    state.parts = [];
    state.size = 0;
    return bytes;
  };

  /** Ends the current line; `newline` says whether it ended with one (else the stream ended). */
  const finishLine = (stream: 'stdout' | 'stderr', newline: boolean): void => {
    const state = states[stream];
    const bytes = take(state);
    if (state.overlong) {
      output(
        stream,
        state.decoder.write(bytes) + (newline ? state.decoder.end() + '\n' : state.decoder.end()),
      );
      state.overlong = false;
      return;
    }
    const event = stream === 'stdout' ? framed(bytes) : null;
    if (event) sink(event);
    else output(stream, bytes.toString('utf8') + (newline ? '\n' : ''));
  };

  const append = (stream: 'stdout' | 'stderr', piece: Buffer): void => {
    if (piece.length === 0) return;
    const state = states[stream];
    state.parts.push(piece);
    state.size += piece.length;
    if (state.size > maxLineBytes) {
      state.overlong = true;
      output(stream, state.decoder.write(take(state)));
    }
  };

  return {
    push(stream, chunk) {
      let start = 0;
      for (;;) {
        const at = chunk.indexOf(NEWLINE, start);
        if (at === -1) break;
        append(stream, chunk.subarray(start, at));
        finishLine(stream, true);
        start = at + 1;
      }
      append(stream, chunk.subarray(start));
    },
    end() {
      for (const stream of ['stdout', 'stderr'] as const) {
        const state = states[stream];
        if (state.size > 0 || state.overlong) finishLine(stream, false);
      }
    },
  };
}
