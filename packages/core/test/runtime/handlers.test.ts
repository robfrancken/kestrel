import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { silentLogger, startCore, type CoreHandle, type StartCoreOptions } from '../../src';
import { runtimeInternals } from '../../src/runtime/internals';
import type { OriginPort } from '../../src/services';

// The runtime's handlers through startCore and a real RPC client, with the core's test seams.

const paths = { dataDir: '/nowhere/data', tempDir: '/nowhere/tmp', logsDir: '/nowhere/logs' };
const handles: CoreHandle[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
});

function start(options: Partial<StartCoreOptions> = {}): CoreHandle {
  const handle = startCore({
    parentPort: null,
    paths,
    logger: silentLogger,
    validateResults: true,
    ...options,
  });
  handles.push(handle);
  return handle;
}

function connectWindow(core: CoreHandle, windowId = 'w1'): { client: CoreClient; origin: OriginPort } {
  const [client, server] = createMemoryPair();
  const origin = core.connect(server);
  return { client: createCoreClient(client, { windowId, validateResults: true }), origin };
}

describe('prompts.respond', () => {
  it('answers a prompt sent to the window, and rejects ids it does not own', async () => {
    const core = start();
    const a = connectWindow(core, 'a');
    const b = connectWindow(core, 'b');
    await a.client.drivers.list();
    await b.client.drivers.list();
    const requested = new Promise<string>((resolve) =>
      a.client.on('prompt.request', (request) => resolve(request.promptId)),
    );
    const answer = runtimeInternals(core.services).prompts.ask<'secret'>(a.origin, {
      kind: 'secret',
      connectionId: 'x',
      secret: 'dbPassword',
      label: 'Password for u@h',
      canRemember: true,
    });
    const promptId = await requested;
    const response = { kind: 'secret' as const, value: 'pw', remember: false };
    await expect(b.client.prompts.respond({ promptId, response })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await a.client.prompts.respond({ promptId, response });
    await expect(answer).resolves.toEqual(response);
    await expect(a.client.prompts.respond({ promptId, response })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
