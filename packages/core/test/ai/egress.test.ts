import { describe, expect, it } from 'vitest';

import { aiOwner, AI_PURPOSE, providerFetch } from '#core/ai/egress';
import { useAiCore } from './harness';
import { useMockProvider } from './mock-provider';

// AI providers through the core's egress gate (WP 5.16 PR 2, plan §3.2, AI-1, AI-2): each provider, loopback ones
// included, has its own `ai:<id>` rule only while AI is on. Off, removed or moved, the rule goes; another owner's rule
// for the same host never admits an AI call. The ledger names the provider.

const f = useAiCore();
const mock = useMockProvider();

const ollamaAt = (origin: string) =>
  ({ kind: 'openaiCompatible', name: 'Ollama', baseUrl: `${origin}/v1`, model: 'llama' }) as const;
const loopback = (port: number) => ({ host: '127.0.0.1', port, protocol: 'https' as const });

/** Whether the provider's own rule lets its calls through to `host`:`port`. */
function covers(id: string, port: number, host = '127.0.0.1'): boolean {
  try {
    f.gate().checkOwn({ host, port, protocol: 'https' }, { ...AI_PURPOSE, source: aiOwner(id) });
    return true;
  } catch {
    return false;
  }
}

describe('provider rules', () => {
  it('no provider rule while AI is off', async () => {
    const { id } = await f.app.ai.providers.save({ provider: ollamaAt(mock.origin) });
    expect(covers(id, mock.port)).toBe(false);
  });

  it('a loopback provider gets a rule while AI is on, and none while off', async () => {
    const { id } = await f.app.ai.providers.save({ provider: ollamaAt(mock.origin) });
    await f.app.ai.setEnabled({ enabled: true });
    expect(covers(id, mock.port)).toBe(true);
    await f.app.ai.setEnabled({ enabled: false });
    expect(covers(id, mock.port)).toBe(false);
  });

  it('setEnabled(false) revokes every rule', async () => {
    await f.app.ai.setEnabled({ enabled: true });
    const one = await f.app.ai.providers.save({ provider: ollamaAt(mock.origin) });
    const two = await f.app.ai.providers.save({
      provider: { kind: 'anthropic', name: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: '' },
    });
    expect([covers(one.id, mock.port), covers(two.id, 443, 'api.anthropic.com')]).toEqual([true, true]);
    await f.app.ai.setEnabled({ enabled: false });
    expect([covers(one.id, mock.port), covers(two.id, 443, 'api.anthropic.com')]).toEqual([false, false]);
  });

  it('removing a provider revokes its rule, and moving it replaces the rule', async () => {
    await f.app.ai.setEnabled({ enabled: true });
    const { id } = await f.app.ai.providers.save({ provider: ollamaAt(mock.origin) });
    await f.app.ai.providers.save({ provider: { ...ollamaAt('http://127.0.0.1:1'), id } });
    expect(covers(id, mock.port)).toBe(false);
    expect(covers(id, 1)).toBe(true);
    await f.app.ai.providers.remove({ id });
    expect(covers(id, 1)).toBe(false);
  });

  it('a core that starts with AI on has the rule before its first call to the provider', async () => {
    await f.app.ai.setEnabled({ enabled: true });
    const { id } = await f.app.ai.providers.save({ provider: ollamaAt(mock.origin) });
    f.restart();
    mock.respond = () => ({
      headers: { 'content-type': 'application/json' },
      chunks: ['{"data":[{"id":"llama"}]}'],
    });
    await expect(f.app.ai.providers.test({ id })).resolves.toEqual({ ok: true, models: ['llama'] });
    expect(covers(id, mock.port)).toBe(true);
  });

  it('with AI off, a call to a host a GitHub account allows is refused, loopback included', async () => {
    const { id } = await f.app.ai.providers.save({ provider: ollamaAt(mock.origin) });
    f.gate().allowFor({ kind: 'account', id: 'a1' }, [loopback(mock.port)], {
      applet: 'review',
      reason: 'api',
    });
    await expect(providerFetch(f.gate(), id)(`${mock.origin}/v1/models`, {})).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
    });
    expect(mock.requests).toEqual([]);
  });

  it('the ledger names the provider, and its rows are allowed only while AI is on', async () => {
    await f.app.ai.setEnabled({ enabled: true });
    const { id } = await f.app.ai.providers.save({
      provider: {
        kind: 'openaiCompatible',
        name: 'OpenRouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'm',
      },
    });
    f.gate().noteUse(
      { host: 'openrouter.ai', port: 443, protocol: 'https' },
      { ...AI_PURPOSE, source: aiOwner(id) },
    );
    const providerRow = async () =>
      (await f.app.egress.ledger()).find((row) => row.source.kind === 'provider');
    await expect(providerRow()).resolves.toMatchObject({
      host: 'openrouter.ai',
      applet: 'core',
      reason: 'ai',
      source: aiOwner(id),
      sourceName: 'OpenRouter',
      allowed: true,
    });
    await f.app.ai.setEnabled({ enabled: false });
    await expect(providerRow()).resolves.toMatchObject({ sourceName: 'OpenRouter', allowed: false });
    await f.app.ai.providers.remove({ id });
    await expect(providerRow()).resolves.toMatchObject({ sourceName: null, allowed: false });
  });
});
