import { describe, expect, it } from 'vitest';

import { parseSse, SSE_EVENT_MAX, SSE_LINE_MAX, SSE_STREAM_MAX } from '#core/ai/sse';

// The SSE parser both providers' streams go through (WP 5.16 PR 2, plan §3.1.4): UTF-8 decoded across chunk
// boundaries, LF, CRLF and CR, comment lines skipped, multi-line data. Its caps each end the stream with IO_ERROR and
// cancel the body: a line over 1 MiB, one event's data over 1 MiB, more than 8 MiB read in all, pings included.

const encoder = new TextEncoder();
const bytes = (chunk: string | number[]): Uint8Array =>
  typeof chunk === 'string' ? encoder.encode(chunk) : Uint8Array.from(chunk);

/** A body that sends `chunks` one read at a time, and says whether it was cancelled. */
function body(...chunks: (string | number[])[]) {
  const state = { cancelled: false };
  const queue = chunks.map(bytes);
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = queue.shift();
      if (next === undefined) controller.close();
      else controller.enqueue(next);
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

/** A body that never ends: `chunk` again on every read. */
function endless(chunk: string) {
  const state = { cancelled: false, reads: 0 };
  const data = bytes(chunk);
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      state.reads++;
      controller.enqueue(data);
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { stream, state };
}

async function collect(stream: ReadableStream<Uint8Array>, signal = new AbortController().signal) {
  const events = [];
  for await (const event of parseSse(stream, signal)) events.push(event);
  return events;
}

describe('parseSse', () => {
  it('decodes a UTF-8 character split across chunks', async () => {
    // é is C3 A9; 🦅 is F0 9F A6 85.
    const { stream } = body('data: caf', [0xc3], [0xa9, 0x20, 0xf0, 0x9f], [0xa6, 0x85], '\n\n');
    await expect(collect(stream)).resolves.toEqual([{ event: null, data: 'café 🦅' }]);
  });

  it('reads LF, CRLF and CR line ends, a CRLF split across chunks included', async () => {
    const { stream } = body('event: a\r\ndata: 1\r\n\r\n', 'data: 2\r', '\n\r\n', 'data: 3\r\rdata: 4\n\n');
    await expect(collect(stream)).resolves.toEqual([
      { event: 'a', data: '1' },
      { event: null, data: '2' },
      { event: null, data: '3' },
      { event: null, data: '4' },
    ]);
  });

  it('skips comment lines, and a block with no data gives no event', async () => {
    const { stream } = body(': ping\n\n:\n\nevent: ping\n\ndata: x\n\n');
    await expect(collect(stream)).resolves.toEqual([{ event: null, data: 'x' }]);
  });

  it('joins multi-line data with LF, and drops one space after the colon only', async () => {
    const { stream } = body('data: a\ndata:b\ndata:  c\ndata\n\n');
    await expect(collect(stream)).resolves.toEqual([{ event: null, data: 'a\nb\n c\n' }]);
  });

  it('names each event by its own event line, and ignores id, retry and unknown fields', async () => {
    const { stream } = body('event: message_start\nid: 1\nretry: 10\nfoo: bar\ndata: {}\n\ndata: [DONE]\n\n');
    await expect(collect(stream)).resolves.toEqual([
      { event: 'message_start', data: '{}' },
      { event: null, data: '[DONE]' },
    ]);
  });

  it('drops an event the stream ends in the middle of', async () => {
    const { stream } = body('data: whole\n\ndata: half');
    await expect(collect(stream)).resolves.toEqual([{ event: null, data: 'whole' }]);
  });

  it('a line over 1 MiB ends with IO_ERROR and cancels the body', async () => {
    const piece = 'x'.repeat(256 * 1024);
    const { stream, state } = body('data: ', piece, piece, piece, piece, '\n\n');
    await expect(collect(stream)).rejects.toMatchObject({ code: 'IO_ERROR' });
    expect(state.cancelled).toBe(true);
    expect(SSE_LINE_MAX).toBe(1024 * 1024);
  });

  it('an event whose data lines add up to over 1 MiB ends with IO_ERROR', async () => {
    const line = `data: ${'y'.repeat(64 * 1024)}\n`;
    const { stream, state } = body(...Array.from({ length: 17 }, () => line), '\n');
    await expect(collect(stream)).rejects.toMatchObject({ code: 'IO_ERROR' });
    expect(state.cancelled).toBe(true);
    expect(SSE_EVENT_MAX).toBe(1024 * 1024);
  });

  it('a stream over 8 MiB, pings only, ends with IO_ERROR', async () => {
    const pings = 'event: ping\ndata: {"type":"ping"}\n\n'.repeat(2048);
    const { stream, state } = endless(pings);
    const seen: unknown[] = [];
    await expect(
      (async () => {
        for await (const event of parseSse(stream, new AbortController().signal)) seen.push(event);
      })(),
    ).rejects.toMatchObject({ code: 'IO_ERROR' });
    expect(state.cancelled).toBe(true);
    expect(state.reads * bytes(pings).byteLength).toBeGreaterThan(SSE_STREAM_MAX);
    expect(state.reads * bytes(pings).byteLength).toBeLessThan(SSE_STREAM_MAX + 2 * bytes(pings).byteLength);
    expect(SSE_STREAM_MAX).toBe(8 * 1024 * 1024);
  });

  it('an abort ends with CANCELLED and cancels the body', async () => {
    const { stream, state } = endless('data: x\n\n');
    const controller = new AbortController();
    let count = 0;
    await expect(
      (async () => {
        for await (const event of parseSse(stream, controller.signal)) {
          expect(event.data).toBe('x');
          if (++count === 3) controller.abort();
        }
      })(),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(state.cancelled).toBe(true);
  });

  it('a consumer that stops early cancels the body', async () => {
    const { stream, state } = endless('data: x\n\n');
    for await (const event of parseSse(stream, new AbortController().signal)) {
      expect(event.data).toBe('x');
      break;
    }
    expect(state.cancelled).toBe(true);
  });
});
