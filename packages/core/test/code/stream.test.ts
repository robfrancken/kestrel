import type { CodeRunEvent } from '@suite/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createStreamParser } from '../../src/applets/code/stream';

// Run-code design §3.4: the framed event stream.

const MARKER = 'a'.repeat(32);
const frame = (event: unknown, marker = MARKER) => `\x1e${marker}\x1f${JSON.stringify(event)}\n`;

function parse(
  chunks: Array<['stdout' | 'stderr', Buffer | string]>,
  opts?: { maxLineBytes?: number },
): CodeRunEvent[] {
  const events: CodeRunEvent[] = [];
  const parser = createStreamParser(MARKER, (event) => events.push(event), opts);
  for (const [stream, chunk] of chunks)
    parser.push(stream, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  parser.end();
  return events;
}

/** Merges consecutive output of one stream, as the run manager does. */
function merged(events: CodeRunEvent[]): CodeRunEvent[] {
  const out: CodeRunEvent[] = [];
  for (const event of events) {
    const last = out.at(-1);
    if (event.type === 'output' && last?.type === 'output' && last.stream === event.stream)
      out[out.length - 1] = { ...last, text: last.text + event.text };
    else out.push(event);
  }
  return out;
}

const started = { type: 'status', code: 'started', detail: '8.3.0' };
const result = { type: 'result', node: { type: 'int', value: '2' } };

describe('createStreamParser', () => {
  it('turns framed stdout lines into events and other lines into output', () => {
    const text = `hello\n${frame(started)}world\r\n${frame(result)}`;
    expect(parse([['stdout', text]])).toEqual([
      { type: 'output', stream: 'stdout', text: 'hello\n' },
      started,
      { type: 'output', stream: 'stdout', text: 'world\r\n' },
      result,
    ]);
  });

  it('accepts a framed line ending in \\r\\n', () => {
    expect(parse([['stdout', frame(result).replace('\n', '\r\n')]])).toEqual([result]);
  });

  it('parses events split across chunks at every byte offset', () => {
    const bytes = Buffer.from(`x\n${frame(started)}é${frame(result)}tail`);
    const whole = merged(parse([['stdout', bytes]]));
    for (let at = 0; at <= bytes.length; at++) {
      const split = merged(
        parse([
          ['stdout', bytes.subarray(0, at)],
          ['stdout', bytes.subarray(at)],
        ]),
      );
      expect(split).toEqual(whole);
    }
    expect(whole).toEqual([
      { type: 'output', stream: 'stdout', text: 'x\n' },
      started,
      { type: 'output', stream: 'stdout', text: `é${frame(result)}tail` },
    ]);
  });

  it('gives the same events however the stream is chunked (property)', () => {
    const bytes = Buffer.from(`a\n${frame(started)}ü€😀\n${frame(result)}\nend`);
    const whole = merged(parse([['stdout', bytes]]));
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: 1, max: bytes.length - 1 }), { maxLength: 8 }), (cuts) => {
        const points = [0, ...cuts.sort((a, b) => a - b), bytes.length];
        const chunks: Array<['stdout', Buffer]> = [];
        for (let i = 1; i < points.length; i++)
          chunks.push(['stdout', bytes.subarray(points[i - 1], points[i])]);
        expect(merged(parse(chunks))).toEqual(whole);
      }),
    );
  });

  it('keeps multi-byte characters whole when a chunk splits them', () => {
    const bytes = Buffer.from('😀 ok\n');
    expect(
      parse([
        ['stdout', bytes.subarray(0, 2)],
        ['stdout', bytes.subarray(2)],
      ]),
    ).toEqual([{ type: 'output', stream: 'stdout', text: '😀 ok\n' }]);
  });

  it('treats a wrong marker, invalid JSON and unknown events as output', () => {
    const lines = [
      frame(result, 'b'.repeat(32)),
      `\x1e${MARKER}\x1f{not json\n`,
      frame({ type: 'nope' }),
      frame({ type: 'status', code: 'notACode' }),
    ];
    expect(parse([['stdout', lines.join('')]])).toEqual(
      lines.map((text) => ({ type: 'output', stream: 'stdout', text })),
    );
  });

  it('never parses stderr as events', () => {
    expect(parse([['stderr', `warn\n${frame(result)}`]])).toEqual([
      { type: 'output', stream: 'stderr', text: 'warn\n' },
      { type: 'output', stream: 'stderr', text: frame(result) },
    ]);
  });

  it('keeps stdout and stderr lines apart when they interleave', () => {
    expect(
      parse([
        ['stdout', 'part'],
        ['stderr', 'err\n'],
        ['stdout', 'ial\n'],
      ]),
    ).toEqual([
      { type: 'output', stream: 'stderr', text: 'err\n' },
      { type: 'output', stream: 'stdout', text: 'partial\n' },
    ]);
  });

  it('flushes a line without a newline at the end', () => {
    expect(parse([['stdout', 'no newline']])).toEqual([
      { type: 'output', stream: 'stdout', text: 'no newline' },
    ]);
  });

  it('streams a line longer than the limit as raw output in pieces, even a framed one', () => {
    const big = `\x1e${MARKER}\x1f${JSON.stringify({ type: 'output', stream: 'stdout', text: 'x'.repeat(5 * 1024 * 1024) })}\n`;
    const events = parse([['stdout', big]]);
    expect(events.length).toBeGreaterThan(1);
    expect(events.every((e) => e.type === 'output' && e.stream === 'stdout')).toBe(true);
    expect(merged(events)).toEqual([{ type: 'output', stream: 'stdout', text: big }]);
  });

  it('keeps multi-byte characters whole across the pieces of an overlong line', () => {
    const text = `${'é'.repeat(20)}\nnext\n`;
    const events = parse([['stdout', text]], { maxLineBytes: 7 });
    expect(merged(events)).toEqual([{ type: 'output', stream: 'stdout', text }]);
    for (const event of events) if (event.type === 'output') expect(event.text).not.toContain('�');
  });
});
