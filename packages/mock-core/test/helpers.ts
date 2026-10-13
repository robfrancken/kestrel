import type { CoreEventName, CoreEvents } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import type { StorageLike } from '../src';
import { CONNECTION_IDS, createMockCore, type MockCore, type MockCoreOptions } from '../src/testing';

export { CONNECTION_IDS };

export const ids = CONNECTION_IDS;

/** A mock core with a validating client; closed by `close()`. */
export function setup(options: MockCoreOptions = {}): {
  mock: MockCore;
  core: CoreClient;
  close: () => void;
} {
  const mock = createMockCore({ validateResults: true, ...options });
  const core = mock.createClient({ windowId: 'w1', validateResults: true });
  return { mock, core, close: () => mock.close() };
}

/** Records every event of the given names, in order. */
export function record<E extends CoreEventName>(
  core: CoreClient,
  names: E[],
): { name: E; payload: CoreEvents[E] }[] {
  const seen: { name: E; payload: CoreEvents[E] }[] = [];
  for (const name of names)
    core.on(name, (payload) => seen.push({ name, payload: payload as CoreEvents[E] }));
  return seen;
}

/** Resolves once `predicate` holds, polling every 5 ms (up to `timeoutMs`). */
export async function until(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for a condition');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Opens a connection, accepting any host-key prompt once. */
export async function open(core: CoreClient, id: string): Promise<void> {
  const off = core.on('prompt.request', (prompt) => {
    if (prompt.kind === 'hostKey')
      void core.prompts.respond({
        promptId: prompt.promptId,
        response: { kind: 'hostKey', decision: 'acceptOnce' },
      });
    if (prompt.kind === 'secret')
      void core.prompts.respond({
        promptId: prompt.promptId,
        response: { kind: 'secret', value: 'pw', remember: false },
      });
  });
  try {
    await core.connections.open({ id });
  } finally {
    off();
  }
}

/** localStorage stand-in, so a test can reload the mock against the same storage. */
export function memoryStorage(): StorageLike {
  const data = new Map<string, string>();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}
