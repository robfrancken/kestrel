import net from 'node:net';

import type { AiRequest } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useAiCore } from './harness';
import { useMockProvider } from './mock-provider';

// AI-1 (WP 5.16 PR 4, review focus 2): with AI off, no ai.* method sends anything anywhere. Every method, with a
// remote provider and a loopback one saved, makes no gate.fetch call and opens no socket, and the mock provider
// receives nothing.

const f = useAiCore();
const mock = useMockProvider();

afterEach(() => {
  vi.restoreAllMocks();
});

const ask = (providerId: string | null): AiRequest => ({
  providerId,
  task: 'generate',
  prompt: 'Orders placed this week',
  connectionId: null,
  database: null,
  schema: null,
  sql: null,
  error: null,
  plan: null,
  rows: null,
});

describe('with AI off', () => {
  it('no ai.* method calls the gate or opens a socket, loopback included', async () => {
    // Saved while on, so each has had a rule; then off.
    await f.app.ai.setEnabled({ enabled: true });
    const remote = await f.app.ai.providers.save({
      provider: { kind: 'anthropic', name: 'Remote', baseUrl: 'https://api.example.com', model: 'm' },
    });
    const local = await f.app.ai.providers.save({
      provider: { kind: 'openaiCompatible', name: 'Local', baseUrl: `${mock.origin}/v1`, model: 'm' },
    });
    await f.app.ai.providers.setKey({ id: remote.id, key: 'sk-remote-0000000000' });
    const { hash } = await f.app.ai.context({ request: ask(local.id) });
    await f.app.ai.setEnabled({ enabled: false });

    const fetched = vi.spyOn(f.gate(), 'fetch');
    const connected = vi.spyOn(net.Socket.prototype, 'connect');
    const settle = (call: Promise<unknown>) =>
      call.then(
        () => undefined,
        () => undefined,
      );
    for (const id of [remote.id, local.id]) {
      await settle(f.app.ai.providers.test({ id }));
      await settle(f.app.ai.providers.models({ id }));
      await settle(f.app.ai.providers.setKey({ id, key: 'sk-other-000000000000' }));
      await settle(f.app.ai.providers.setDefault({ id }));
      await settle(f.app.ai.context({ request: ask(id) }));
    }
    await settle(f.app.ai.status());
    await settle(f.app.ai.access.list());
    await settle(f.app.ai.complete({ contextHash: hash }));
    await settle(f.app.ai.cancel({ runId: 'r1' }));
    await settle(
      f.app.ai.providers.save({
        provider: { kind: 'openaiCompatible', name: 'New', baseUrl: `${mock.origin}/v1`, model: 'm' },
      }),
    );
    await settle(f.app.ai.providers.remove({ id: remote.id }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(fetched).not.toHaveBeenCalled();
    expect(connected).not.toHaveBeenCalled();
    expect(mock.requests).toEqual([]);
    await expect(f.app.ai.complete({ contextHash: hash })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      data: { blocked: 'aiDisabled' },
    });
  });
});
