import { describe, expect, it } from 'vitest';

import { KEY, useAiHarness } from './harness';
import { ANSWER } from './provider';

// WP 5.16 PR 9, acceptance 1 to 3 end to end, against the real core over RPC and a local provider of each kind:
// 1. with AI off, no AI request leaves the core, to either provider;
// 2. the context obeys each connection's opt-in and the production rules, and what View context shows is what the
//    provider receives, byte for byte;
// 3. answers stream and cancel for both kinds, and errors map clearly (a refused key, a rate limit, the network).

const h = useAiHarness();

/** The provider's view of a completion: its system and user text, whichever dialect carried them. */
function sentText(body: string): { system: string; user: string } {
  const json = JSON.parse(body) as {
    system?: string;
    messages: { role: string; content: string }[];
  };
  const system = json.system ?? json.messages.find((m) => m.role === 'system')?.content ?? '';
  const user = json.messages.find((m) => m.role === 'user')?.content ?? '';
  return { system, user };
}

const completions = () => h.provider.requests.filter((r) => r.method === 'POST');

describe('acceptance 1: AI off', () => {
  it('no ai.* call reaches either provider, and nothing is listed in the ledger', async () => {
    const preview = await h.app.ai.context({ request: h.request() });
    await h.app.ai.setEnabled({ enabled: false });
    const settle = (call: Promise<unknown>) =>
      call.then(
        () => undefined,
        () => undefined,
      );
    for (const id of Object.values(h.providers)) {
      await settle(h.app.ai.providers.test({ id }));
      await settle(h.app.ai.providers.models({ id }));
      await expect(h.app.ai.context({ request: h.request({ providerId: id }) })).resolves.toMatchObject({
        blocked: 'aiDisabled',
        user: '',
      });
    }
    await expect(h.app.ai.complete({ contextHash: preview.hash })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      data: { blocked: 'aiDisabled' },
    });
    expect(h.provider.requests).toEqual([]);
    expect(JSON.stringify(await h.app.egress.ledger())).not.toContain(`:${h.provider.port}`);
  });
});

describe('acceptance 2: what is sent', () => {
  it.each(['anthropic', 'openai'] as const)(
    '%s: the provider receives exactly the text View context showed',
    async (kind) => {
      await h.app.ai.access.set({ connectionId: h.ids.local, enabled: true });
      const { preview, done } = await h.send(
        h.request({ providerId: h.providers[kind], connectionId: h.ids.local, sql: 'SELECT * FROM orders' }),
      );
      expect(done).toMatchObject({ status: 'ok', error: null, truncated: false });
      expect(preview.parts.map((p) => p.kind)).toEqual(['instructions', 'prompt', 'sql', 'schema']);
      const [sent] = completions();
      expect(sentText(sent!.body)).toEqual({ system: preview.system, user: preview.user });
      // The key goes only in its header, to its provider, and never into the request's body.
      if (kind === 'anthropic') expect(sent!.headers['x-api-key']).toBe(KEY);
      else expect(sent!.headers['authorization']).toBeUndefined();
      expect(sent!.body).not.toContain(KEY);
    },
  );

  it('each connection’s opt-in and the production rules', async () => {
    const ask = (connectionId: string, rows: { resultId: string; count: number } | null = null) =>
      h.app.ai.context({ request: h.request({ connectionId, rows }) });
    // Not opted in: nothing is built.
    await expect(ask(h.ids.local)).resolves.toMatchObject({ blocked: 'noAccess', user: '' });
    await expect(ask(h.ids.live)).resolves.toMatchObject({ blocked: 'noAccess' });
    // A production connection needs its name typed.
    await expect(h.app.ai.access.set({ connectionId: h.ids.live, enabled: true })).rejects.toMatchObject({
      data: { reason: 'nameMismatch' },
    });
    await h.app.ai.access.set({ connectionId: h.ids.live, enabled: true, confirmName: 'shop-live' });
    await h.app.ai.access.set({ connectionId: h.ids.local, enabled: true });
    // Schema by default, never rows unless asked for, and never a production connection's rows.
    const local = await ask(h.ids.local);
    expect(local).toMatchObject({ blocked: null, needsReview: true });
    expect(local.parts.map((p) => p.kind)).not.toContain('rows');
    expect(local.user).toContain('"orders"');
    expect(local.user).not.toContain('second');
    const liveRows = await h.resultOf(h.ids.live, 'SELECT * FROM orders');
    await expect(ask(h.ids.live, { resultId: liveRows, count: 2 })).resolves.toMatchObject({
      blocked: 'protectedRows',
      user: '',
    });
    // Rows from another connection than the request's are refused.
    await expect(ask(h.ids.local, { resultId: liveRows, count: 2 })).rejects.toMatchObject({
      data: { reason: 'resultMismatch' },
    });
    const localRows = await h.resultOf(h.ids.local, 'SELECT * FROM orders');
    const withRows = await ask(h.ids.local, { resultId: localRows, count: 2 });
    expect(withRows).toMatchObject({ blocked: null, needsReview: true });
    expect(withRows.parts).toContainEqual(expect.objectContaining({ kind: 'rows', count: 2 }));
    expect(withRows.user).toContain('second');
    expect(completions()).toEqual([]);
  });
});

describe('acceptance 3: streaming, cancel and errors', () => {
  it.each(['anthropic', 'openai'] as const)('%s: streams the answer, and cancels', async (kind) => {
    const { done } = await h.send(h.request({ providerId: h.providers[kind] }));
    expect(done).toMatchObject({ status: 'ok', usage: { inputTokens: 40, outputTokens: 12 } });
    expect(h.text(done.runId)).toBe(ANSWER.join(''));

    h.provider.next.push('hang');
    const preview = await h.app.ai.context({ request: h.request({ providerId: h.providers[kind] }) });
    const { runId } = await h.app.ai.complete({ contextHash: preview.hash });
    await expect.poll(() => completions().length).toBe(2);
    await h.app.ai.cancel({ runId });
    await expect.poll(() => h.finished.find((f) => f.runId === runId)?.status).toBe('cancelled');
  });

  it.each(['anthropic', 'openai'] as const)(
    '%s: a refused key and a rate limit map clearly',
    async (kind) => {
      h.provider.next.push(
        {
          status: 401,
          body: { error: { type: 'authentication_error', message: `invalid x-api-key ${KEY}` } },
        },
        { status: 429, body: { error: { type: 'rate_limit_error', message: 'slow down' } } },
      );
      const refused = await h.send(h.request({ providerId: h.providers[kind] }));
      expect(refused.done).toMatchObject({ status: 'error', error: { code: 'AUTH_FAILED' } });
      expect(refused.done.error!.message).toContain(`127.0.0.1:${h.provider.port}`);
      // The Anthropic provider holds the key, so its echo is scrubbed (the other has none to echo).
      if (kind === 'anthropic') expect(JSON.stringify(refused.done)).not.toContain(KEY);
      const limited = await h.send(h.request({ providerId: h.providers[kind] }));
      expect(limited.done).toMatchObject({
        status: 'error',
        error: { code: 'RATE_LIMITED', retryable: true },
      });
    },
  );

  it('a provider that can’t be reached fails with a network error, not a hang', async () => {
    const port = h.provider.port;
    await h.provider.close();
    const { done } = await h.send(h.request({ providerId: h.providers.openai }));
    expect(done.status).toBe('error');
    expect(done.error?.code).toMatch(/^(CONNECTION_REFUSED|IO_ERROR)$/);
    expect(done.error?.message).toContain(`127.0.0.1:${port}`);
  });
});
