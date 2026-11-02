import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import {
  createMemoryTransportPair,
  createNdjsonDecoder,
  createStreamTransport,
  encodeNdjson,
  MAX_PENDING_WRITE_BYTES,
  type ProtocolTransport,
} from '#driver-api/protocol';

// NDJSON framing and the transports over it (WP 5.1 §3.3.1, §3.3.4): every line from a driver is untrusted bytes.

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

function decoder(maxBytes?: number) {
  const messages: unknown[] = [];
  const errors: Error[] = [];
  const d = createNdjsonDecoder(
    (value) => messages.push(value),
    (error) => errors.push(error),
    maxBytes,
  );
  return { d, messages, errors };
}

const nextMessage = (transport: ProtocolTransport): Promise<unknown> =>
  new Promise((resolve) => {
    const off = transport.onMessage((value) => {
      off();
      resolve(value);
    });
  });

describe('createNdjsonDecoder', () => {
  it('decodes a message split over three chunks once', () => {
    const { d, messages } = decoder();
    const line = bytes(encodeNdjson({ jsonrpc: '2.0', method: 'exit', params: {} }));
    d.push(line.subarray(0, 5));
    d.push(line.subarray(5, 20));
    expect(messages).toEqual([]);
    d.push(line.subarray(20));
    expect(messages).toEqual([{ jsonrpc: '2.0', method: 'exit', params: {} }]);
  });

  it('decodes two messages in one chunk as two', () => {
    const { d, messages } = decoder();
    d.push(bytes(`${encodeNdjson({ a: 1 })}${encodeNdjson({ b: 2 })}`));
    expect(messages).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it('keeps a multi-byte character split between chunks', () => {
    const { d, messages, errors } = decoder();
    const line = bytes(encodeNdjson({ name: 'wörld €' }));
    const at = line.indexOf(0xe2) + 1; // inside the euro sign's three bytes
    d.push(line.subarray(0, at));
    d.push(line.subarray(at));
    expect(errors).toEqual([]);
    expect(messages).toEqual([{ name: 'wörld €' }]);
  });

  it('ignores blank lines', () => {
    const { d, messages, errors } = decoder();
    d.push(bytes('\n  \n{"a":1}\r\n\n'));
    expect(errors).toEqual([]);
    expect(messages).toEqual([{ a: 1 }]);
  });

  it('reports invalid UTF-8', () => {
    const { d, messages, errors } = decoder();
    d.push(Uint8Array.of(0x22, 0xff, 0xfe, 0x22, 0x0a));
    expect(messages).toEqual([]);
    expect(errors).toHaveLength(1);
  });

  it('reports a line that is not JSON, and decodes nothing after an error', () => {
    const { d, messages, errors } = decoder();
    d.push(bytes('not json\n{"a":1}\n'));
    expect(errors).toHaveLength(1);
    expect(messages).toEqual([]);
  });

  it('reports a line over the limit before its newline arrives, and nothing more', () => {
    const { d, messages, errors } = decoder(16);
    d.push(bytes('"0123456789abcd"\n')); // 16 bytes: at the limit
    expect(messages).toEqual(['0123456789abcd']);
    d.push(bytes('"0123456789abcde'));
    d.push(bytes('"')); // 17 bytes, no newline yet
    expect(errors).toHaveLength(1);
    d.push(bytes('\n{"a":1}\n'));
    d.end();
    expect(errors).toHaveLength(1);
    expect(messages).toEqual(['0123456789abcd']);
  });

  it('drops __proto__ keys at every depth', () => {
    const { d, messages } = decoder();
    d.push(bytes('{"__proto__":{"x":1},"params":{"options":{"__proto__":{"y":1},"ok":"1"}}}\n'));
    const [message] = messages as Record<string, unknown>[];
    const hasProto = (value: unknown): boolean =>
      typeof value === 'object' &&
      value !== null &&
      (Object.hasOwn(value, '__proto__') || Object.values(value).some(hasProto));
    expect(hasProto(message)).toBe(false);
    expect(message).toEqual({ params: { options: { ok: '1' } } });
    expect(Object.getPrototypeOf(message)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['x']).toBeUndefined();
    expect(({} as Record<string, unknown>)['y']).toBeUndefined();
  });

  it('reports a message listener that throws, and decodes nothing after it', () => {
    const errors: Error[] = [];
    const messages: unknown[] = [];
    const d = createNdjsonDecoder(
      (value) => {
        messages.push(value);
        throw new Error('listener failed');
      },
      (error) => errors.push(error),
    );
    expect(() => d.push(bytes('1\n2\n'))).not.toThrow();
    expect(messages).toEqual([1]);
    expect(errors.map((e) => e.message)).toEqual(['listener failed']);
    d.push(bytes('3\n'));
    expect(messages).toEqual([1]);
  });

  it('decodes a last line without a newline at the end', () => {
    const { d, messages } = decoder();
    d.push(bytes('{"a":1}'));
    expect(messages).toEqual([]);
    d.end();
    expect(messages).toEqual([{ a: 1 }]);
  });
});

describe('encodeNdjson', () => {
  it('writes one line, escaping newlines inside strings', () => {
    const text = encodeNdjson({ sql: 'SELECT 1;\nSELECT 2' });
    expect(text.endsWith('\n')).toBe(true);
    expect(text.slice(0, -1)).not.toContain('\n');
  });
});

describe('createMemoryTransportPair', () => {
  it('delivers a JSON copy, never the sent object', async () => {
    const [a, b] = createMemoryTransportPair();
    const sent = { jsonrpc: '2.0', method: 'rows.credit', params: { executionId: 'x1', batches: 1 } };
    const received = nextMessage(b);
    a.send(sent);
    const got = await received;
    expect(got).toEqual(sent);
    expect(got).not.toBe(sent);
  });

  it('reports an oversized message at the other end', async () => {
    const [a, b] = createMemoryTransportPair(32);
    const error = new Promise<Error>((resolve) => b.onError(resolve));
    const messages: unknown[] = [];
    b.onMessage((value) => messages.push(value));
    a.send({ text: 'x'.repeat(64) });
    expect((await error).message).toMatch(/32 bytes/);
    expect(messages).toEqual([]);
  });

  it('closes the other end when one end closes', async () => {
    const [a, b] = createMemoryTransportPair();
    const closed = new Promise<string>((resolve) => b.onClose(resolve));
    a.close();
    await expect(closed).resolves.toBeTypeOf('string');
  });
});

describe('createStreamTransport', () => {
  it('round-trips 1,000 messages in order over pipes, and reports the end of its input', async () => {
    const toDriver = new PassThrough();
    const toHost = new PassThrough();
    const host = createStreamTransport(toHost, toDriver);
    const driver = createStreamTransport(toDriver, toHost);
    driver.onMessage((value) => driver.send({ echo: value }));
    const got: unknown[] = [];
    const all = new Promise<void>((resolve) =>
      host.onMessage((value) => {
        got.push(value);
        if (got.length === 1000) resolve();
      }),
    );
    for (let i = 0; i < 1000; i++) host.send({ i });
    await all;
    expect(got).toEqual(Array.from({ length: 1000 }, (_, i) => ({ echo: { i } })));
    const closed = new Promise<string>((resolve) => host.onClose(resolve));
    driver.close();
    await expect(closed).resolves.toBeTypeOf('string');
  });

  it('reports a framing error from its input', async () => {
    const input = new PassThrough();
    const transport = createStreamTransport(input, new PassThrough(), 8);
    const error = new Promise<Error>((resolve) => transport.onError(resolve));
    input.write('"0123456789"\n');
    await expect(error).resolves.toBeInstanceOf(Error);
  });

  it("doesn't decode a partial last line when its input fails", async () => {
    const input = new PassThrough();
    const transport = createStreamTransport(input, new PassThrough());
    const messages: unknown[] = [];
    transport.onMessage((value) => messages.push(value));
    const closed = new Promise<string>((resolve) => transport.onClose(resolve));
    transport.onError(() => {});
    input.write('{"partial":');
    input.write('1}');
    input.destroy(new Error('read failed'));
    await expect(closed).resolves.toBe('error');
    expect(messages).toEqual([]);
  });

  it('reports a peer that stops reading, once, past the pending-write limit', () => {
    let writableLength = 0;
    const output = {
      write: () => true,
      end: () => {},
      get writableLength() {
        return writableLength;
      },
    };
    const transport = createStreamTransport(new PassThrough(), output);
    const errors: Error[] = [];
    transport.onError((error) => errors.push(error));
    transport.send({ a: 1 });
    expect(errors).toEqual([]);
    writableLength = MAX_PENDING_WRITE_BYTES + 1;
    transport.send({ a: 2 });
    transport.send({ a: 3 });
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toMatch(/stopped reading/);
  });
});
