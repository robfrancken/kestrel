import type { EgressGate } from '@suite/egress';
import { describe, expect, it } from 'vitest';

import { createHostCalls } from '#core/accounts/host-calls';
import { sendJson } from '#core/accounts/http';

// Review design §3.2: one request to a code host. An answer larger than 10 MB is refused while it is read, and an API
// path can't climb out of the API root, encoded or not.

const MB = 1024 * 1024;
const purpose = { applet: 'core', reason: 'api', source: { kind: 'account', id: 'a1' } } as const;
const get = { method: 'GET', headers: {} } as const;

/** A gate whose fetch answers with `response`, recording the URLs asked for. */
function gateAnswering(response: () => Response): EgressGate & { urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    fetch: (url: string) => (urls.push(url), Promise.resolve(response())),
  } as unknown as EgressGate & {
    urls: string[];
  };
}

/** A body of `chunks` chunks of 1 MB, noting how many were read and whether the reader cancelled it. */
function streamed(chunks: number) {
  const seen = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (seen.pulled === chunks) return controller.close();
      seen.pulled += 1;
      controller.enqueue(new Uint8Array(MB).fill(0x20));
    },
    cancel() {
      seen.cancelled = true;
    },
  });
  return { body, seen };
}

describe('reading an answer', () => {
  it('refuses one whose length says it is larger than 10 MB, without reading it', async () => {
    const { body, seen } = streamed(20);
    const gate = gateAnswering(() => new Response(body, { headers: { 'content-length': String(20 * MB) } }));
    await expect(
      sendJson(gate, purpose, 'https://api.github.com/x', get, AbortSignal.timeout(5_000)),
    ).rejects.toMatchObject({
      code: 'IO_ERROR',
      message: 'api.github.com sent too large an answer',
    });
    expect(seen.pulled).toBeLessThanOrEqual(1);
    expect(seen.cancelled).toBe(true);
  });

  it('stops reading one that grows past 10 MB, whatever its length said', async () => {
    const { body, seen } = streamed(40);
    const gate = gateAnswering(() => new Response(body, { headers: { 'content-length': '2' } }));
    await expect(
      sendJson(gate, purpose, 'https://api.github.com/x', get, AbortSignal.timeout(5_000)),
    ).rejects.toMatchObject({
      code: 'IO_ERROR',
    });
    expect(seen.pulled).toBeLessThanOrEqual(12);
    expect(seen.cancelled).toBe(true);
  });

  it('reads one of up to 10 MB, multi-byte characters across chunks included', async () => {
    const text = JSON.stringify({ title: 'Ünïcödé ✓', pad: ' '.repeat(MB) });
    const bytes = new TextEncoder().encode(text);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += 7) controller.enqueue(bytes.slice(at, at + 7));
        controller.close();
      },
    });
    const gate = gateAnswering(() => new Response(body));
    const result = await sendJson(gate, purpose, 'https://api.github.com/x', get, AbortSignal.timeout(5_000));
    expect(result).toMatchObject({ status: 200, body: { title: 'Ünïcödé ✓' } });
  });

  it('answers CANCELLED when the request is cancelled while its answer is read', async () => {
    const controller = new AbortController();
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(new TextEncoder().encode('{"a":'));
        controller.signal.addEventListener('abort', () =>
          stream.error(new DOMException('aborted', 'AbortError')),
        );
      },
    });
    const gate = gateAnswering(() => new Response(body));
    const sent = sendJson(gate, purpose, 'https://api.github.com/x', get, controller.signal);
    setTimeout(() => controller.abort(), 5);
    await expect(sent).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});

describe('API paths', () => {
  const send = (path: string) => {
    const gate = gateAnswering(() => Response.json({}));
    const calls = createHostCalls(gate, () => new Date());
    const request = { method: 'GET', path, reason: 'api' } as const;
    return {
      gate,
      sent: (async () =>
        calls.send(
          'a1',
          { kind: 'github', host: 'github.acme.internal' },
          'ghp_x',
          request,
          AbortSignal.timeout(5_000),
        ))(),
    };
  };

  it('sends a path of encoded segments under the API root', async () => {
    const { gate, sent } = send('/repos/acme/shop/contents/docs%20site/a.md');
    await sent;
    expect(gate.urls).toEqual([
      'https://github.acme.internal/api/v3/repos/acme/shop/contents/docs%20site/a.md',
    ]);
  });

  it.each([
    '/repos/../../admin',
    '/repos/acme/./shop',
    '/repos/%2e%2e/%2E%2E/admin',
    '/repos/acme/%2E./x',
    '/repos/acme/.%2e/x',
    '/repos/acme/shop/issues/comments/..%2F..%2F..%2Fadmin',
    '/repos/acme?x=1',
    'repos/acme',
  ])('refuses %s, and sends nothing', async (path) => {
    const { gate, sent } = send(path);
    await expect(sent).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(gate.urls).toEqual([]);
  });
});
