import { describe, expect, it } from 'vitest';

import { useAiCore } from './harness';
import { useMockProvider } from './mock-provider';

// AI providers' keys (WP 5.16 PR 2, plan §3.1.3, AI-3): write-only from the renderer, sealed by main's secret storage,
// bound to the provider's kind and base URL, read only for a request, and scrubbed from whatever a provider echoes.

const KEY = 'sk-ant-canary-77e1b0c4d9';

const f = useAiCore();
const mock = useMockProvider();

const anthropicAt = (origin: string) =>
  ({ kind: 'anthropic', name: 'Anthropic', baseUrl: origin, model: 'm1' }) as const;

describe('keys', () => {
  it('setKey never returns the key, and main seals it', async () => {
    const { id } = await f.app.ai.providers.save({ provider: anthropicAt(mock.origin) });
    const saved = await f.app.ai.providers.setKey({ id, key: KEY });
    expect(saved).toMatchObject({ id, hasKey: true });
    expect(JSON.stringify(saved)).not.toContain(KEY);
    expect(JSON.stringify(await f.app.ai.status())).not.toContain(KEY);
    expect(f.sealed).toEqual([KEY]);
    expect(f.wire.join('\n')).not.toContain(KEY);
    await expect(f.app.ai.providers.setKey({ id, key: null })).resolves.toMatchObject({ hasKey: false });
  });

  it('changing kind or base URL clears the key; a new name or model keeps it', async () => {
    const draft = anthropicAt(mock.origin);
    const { id } = await f.app.ai.providers.save({ provider: draft });
    await f.app.ai.providers.setKey({ id, key: KEY });
    await expect(
      f.app.ai.providers.save({ provider: { ...draft, id, name: 'Work', model: 'm2' } }),
    ).resolves.toMatchObject({ hasKey: true });
    await expect(
      f.app.ai.providers.save({ provider: { ...draft, id, baseUrl: `${mock.origin}/` } }),
    ).resolves.toMatchObject({ hasKey: true });
    await expect(
      f.app.ai.providers.save({ provider: { ...draft, id, baseUrl: 'https://api.anthropic.com' } }),
    ).resolves.toMatchObject({ hasKey: false });
    await f.app.ai.providers.setKey({ id, key: KEY });
    await expect(
      f.app.ai.providers.save({
        provider: { ...draft, id, baseUrl: 'https://api.anthropic.com', kind: 'openaiCompatible' },
      }),
    ).resolves.toMatchObject({ hasKey: false });
  });

  it('a 401 body that echoes the key is scrubbed', async () => {
    await f.app.ai.setEnabled({ enabled: true });
    const { id } = await f.app.ai.providers.save({ provider: anthropicAt(mock.origin) });
    await f.app.ai.providers.setKey({ id, key: KEY });
    mock.respond = () => ({
      status: 401,
      headers: { 'content-type': 'application/json' },
      chunks: [
        JSON.stringify({
          type: 'error',
          error: { type: 'authentication_error', message: `invalid x-api-key ${KEY}` },
        }),
      ],
    });
    const tested = await f.app.ai.providers.test({ id });
    expect(tested).toMatchObject({
      ok: false,
      error: { code: 'AUTH_FAILED', detail: 'invalid x-api-key [token]' },
    });
    const error = await f.app.ai.providers.models({ id }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'AUTH_FAILED' });
    expect(mock.requests.map((r) => r.headers['x-api-key'])).toEqual([KEY, KEY]);
    expect(JSON.stringify([tested, error])).not.toContain(KEY);
    expect(f.wire.join('\n')).not.toContain(KEY);
    expect(f.logger.lines.join('\n')).not.toContain(KEY);
  });

  it('an Anthropic provider without a key fails before any request', async () => {
    await f.app.ai.setEnabled({ enabled: true });
    const { id } = await f.app.ai.providers.save({ provider: anthropicAt(mock.origin) });
    await expect(f.app.ai.providers.test({ id })).resolves.toMatchObject({
      ok: false,
      error: { code: 'AUTH_FAILED' },
    });
    expect(mock.requests).toEqual([]);
  });

  it('an OpenAI-compatible provider may have no key, and sends none', async () => {
    await f.app.ai.setEnabled({ enabled: true });
    const { id } = await f.app.ai.providers.save({
      provider: { kind: 'openaiCompatible', name: 'Ollama', baseUrl: `${mock.origin}/v1`, model: 'llama' },
    });
    mock.respond = () => ({
      headers: { 'content-type': 'application/json' },
      chunks: ['{"data":[{"id":"llama"}]}'],
    });
    await expect(f.app.ai.providers.test({ id })).resolves.toEqual({ ok: true, models: ['llama'] });
    expect(mock.requests[0]?.headers.authorization).toBeUndefined();
  });

  it('setKey refuses a provider that doesn’t exist', async () => {
    await expect(f.app.ai.providers.setKey({ id: 'nope', key: KEY })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(f.sealed).toEqual([]);
  });

  it('the store keeps the key as main’s ciphertext only', async () => {
    const { id } = await f.app.ai.providers.save({ provider: anthropicAt(mock.origin) });
    await f.app.ai.providers.setKey({ id, key: KEY });
    expect(f.storeBytes()).not.toContain(KEY);
  });
});
