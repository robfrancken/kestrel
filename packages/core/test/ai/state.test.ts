import { AI_BASE_URL_MAX_BYTES } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { useAiCore } from './harness';
import { eventually, useMockProvider } from './mock-provider';

// The AI switch and providers (WP 5.16 PR 2, plan §3.1, AI-1, AI-2): off by default and held by the core; while off,
// nothing that calls a provider runs. Base URLs are https or loopback http; the first provider saved is the default,
// and removing the default leaves none. Testing a provider lists its models, and gives a new one its model.

const f = useAiCore();
const mock = useMockProvider();

const ollamaAt = (origin: string) =>
  ({ kind: 'openaiCompatible', name: 'Ollama', baseUrl: `${origin}/v1`, model: '' }) as const;
const models = (ids: { id: string; created?: number }[]) => ({
  headers: { 'content-type': 'application/json' },
  chunks: [JSON.stringify({ data: ids })],
});

describe('the switch and providers', () => {
  it('starts off, with no provider, and says each change to every window', async () => {
    await expect(f.app.ai.status()).resolves.toEqual({
      enabled: false,
      defaultProviderId: null,
      providers: [],
    });
    const changes: unknown[] = [];
    f.app.on('ai.changed', (status) => changes.push(status));
    await f.app.ai.setEnabled({ enabled: true });
    await f.app.ai.setEnabled({ enabled: false });
    expect(changes).toEqual([
      { enabled: true, defaultProviderId: null, providers: [] },
      { enabled: false, defaultProviderId: null, providers: [] },
    ]);
  });

  it('refuses a base URL that isn’t https or loopback http, and saves one without its trailing /', async () => {
    for (const baseUrl of [
      'http://192.168.1.20:11434/v1',
      'http://ollama.lan/v1',
      'ftp://h',
      'https://u:p@h',
      'https://h/v1?k=x',
      'https://h/#x',
    ])
      await expect(
        f.app.ai.providers.save({ provider: { ...ollamaAt('x'), baseUrl } }),
        baseUrl,
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'insecureUrl' },
      });
    await expect(
      f.app.ai.providers.save({
        provider: { ...ollamaAt('x'), kind: 'anthropic', baseUrl: 'https://API.anthropic.com:443/' },
      }),
    ).resolves.toMatchObject({ baseUrl: 'https://api.anthropic.com', local: false, hasKey: false });
    await expect(
      f.app.ai.providers.save({ provider: { ...ollamaAt('x'), baseUrl: 'http://[::1]:11434/v1/' } }),
    ).resolves.toMatchObject({ baseUrl: 'http://[::1]:11434/v1', local: true });
  });

  it('checks the base URL’s length once it is normalised, as it is saved', async () => {
    // 2,010 bytes as typed; percent-encoded, each é is six.
    const baseUrl = `https://h/${'é'.repeat(1000)}`;
    expect(Buffer.byteLength(baseUrl)).toBeLessThanOrEqual(AI_BASE_URL_MAX_BYTES);
    await expect(f.app.ai.providers.save({ provider: { ...ollamaAt('x'), baseUrl } })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'insecureUrl' },
    });
    await expect(f.app.ai.status()).resolves.toMatchObject({ providers: [] });
  });

  it('makes the first provider saved the default; removing the default leaves none', async () => {
    const first = await f.app.ai.providers.save({ provider: ollamaAt(mock.origin) });
    const second = await f.app.ai.providers.save({ provider: { ...ollamaAt(mock.origin), name: 'Two' } });
    await expect(f.app.ai.status()).resolves.toMatchObject({ defaultProviderId: first.id });
    await expect(f.app.ai.providers.setDefault({ id: second.id })).resolves.toMatchObject({
      defaultProviderId: second.id,
    });
    await f.app.ai.providers.remove({ id: second.id });
    await expect(f.app.ai.status()).resolves.toMatchObject({
      defaultProviderId: null,
      providers: [{ id: first.id }],
    });
    await expect(f.app.ai.providers.remove({ id: second.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(f.app.ai.providers.setDefault({ id: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('while off, test and models refuse, and the provider gets nothing', async () => {
    const { id } = await f.app.ai.providers.save({ provider: ollamaAt(mock.origin) });
    for (const call of [() => f.app.ai.providers.test({ id }), () => f.app.ai.providers.models({ id })])
      await expect(call()).rejects.toMatchObject({ code: 'UNSUPPORTED', data: { blocked: 'aiDisabled' } });
    expect(mock.requests).toEqual([]);
  });

  it('test lists the models, newest first, and a new provider takes the newest sonnet, else the first', async () => {
    await f.app.ai.setEnabled({ enabled: true });
    const { id } = await f.app.ai.providers.save({ provider: ollamaAt(mock.origin) });
    mock.respond = () =>
      models([
        { id: 'qwen', created: 1 },
        { id: 'llama', created: 2 },
      ]);
    await expect(f.app.ai.providers.test({ id })).resolves.toEqual({ ok: true, models: ['llama', 'qwen'] });
    await expect(f.app.ai.status()).resolves.toMatchObject({ providers: [{ id, model: 'llama' }] });
    // A model the user chose stays.
    mock.respond = () => models([{ id: 'x-sonnet', created: 3 }]);
    await expect(f.app.ai.providers.models({ id })).resolves.toEqual({ models: ['x-sonnet'] });
    await expect(f.app.ai.status()).resolves.toMatchObject({ providers: [{ id, model: 'llama' }] });
  });

  it('a provider that lists no models (404) is ok with none', async () => {
    await f.app.ai.setEnabled({ enabled: true });
    const { id } = await f.app.ai.providers.save({ provider: ollamaAt(mock.origin) });
    mock.respond = () => ({ status: 404, chunks: ['not here'] });
    await expect(f.app.ai.providers.test({ id })).resolves.toEqual({ ok: true, models: [] });
    await expect(f.app.ai.providers.models({ id })).resolves.toEqual({ models: [] });
  });

  it('cancelling the call, or closing the window, stops a model listing', async () => {
    await f.app.ai.setEnabled({ enabled: true });
    const { id } = await f.app.ai.providers.save({ provider: ollamaAt(mock.origin) });
    mock.respond = () => ({ headersDelayMs: 5_000 });
    const controller = new AbortController();
    const listed = f.app.ai.providers.models({ id }, { signal: controller.signal });
    await eventually(() => mock.requests.length === 1);
    controller.abort();
    await expect(listed).rejects.toMatchObject({ code: 'CANCELLED' });
    await eventually(() => mock.requests[0]?.aborted === true);

    const tested = f.app.ai.providers.test({ id }).catch((error: unknown) => error);
    await eventually(() => mock.requests.length === 2);
    f.app.close();
    await tested;
    await eventually(() => mock.requests[1]?.aborted === true);
  });

  it('turning AI off aborts a call in flight', async () => {
    await f.app.ai.setEnabled({ enabled: true });
    const { id } = await f.app.ai.providers.save({ provider: ollamaAt(mock.origin) });
    mock.respond = () => ({ headersDelayMs: 5_000 });
    const tested = f.app.ai.providers.test({ id });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await f.app.ai.setEnabled({ enabled: false });
    await expect(tested).resolves.toMatchObject({ ok: false, error: { code: 'CANCELLED' } });
    expect(mock.requests).toHaveLength(1);
  });
});
