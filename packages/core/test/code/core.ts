import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CoreEventName, EventPayload } from '@suite/contracts';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach } from 'vitest';

import { createMemoryStore, silentLogger, startCore, type AppStore, type CoreHandle } from '#core/index';
import { grantProjectFolder } from '../runtime/fakes';

// The code applet's tests through startCore and a real RPC client.

export const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

const WATCHED = ['code.run.event', 'code.run.finished', 'prompt.request', 'projects.changed'] as const;

export interface Window {
  client: CoreClient;
  /** Every event this window received, in order. */
  events: Array<{ event: string; payload: unknown }>;
  of<E extends CoreEventName>(event: E): Array<EventPayload<E>>;
}

export interface TestCore {
  core: CoreHandle;
  store: AppStore;
  /** Connects one more window. */
  window: (windowId?: string) => Window;
  /** A temp folder removed after the test; the user chose it for a Project or a code run (ROB-121), unless `granted` is false. */
  folder: (granted?: boolean) => string;
}

/** Registers clean-up and returns a starter: each call starts a core with a memory store and one window. */
export function useCore(): (opts?: { store?: AppStore; tempDir?: string }) => TestCore & Window {
  const handles: CoreHandle[] = [];
  const dirs: string[] = [];
  const stores: AppStore[] = [];
  afterEach(() => {
    stores.length = 0;
    for (const handle of handles.splice(0)) handle.close();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const folder = (granted = true): string => {
    const dir = mkdtempSync(path.join(tmpdir(), 'suite-code-'));
    dirs.push(dir);
    if (granted) for (const store of stores) grantProjectFolder(store, dir);
    return dir;
  };
  return (opts = {}) => {
    const store = opts.store ?? createMemoryStore();
    // The folders made so far were chosen too, for the stores started after them.
    for (const dir of dirs) grantProjectFolder(store, dir);
    stores.push(store);
    const tempDir = opts.tempDir ?? folder();
    const core = startCore({
      parentPort: null,
      paths: { dataDir: tempDir, tempDir, logsDir: tempDir },
      store,
      logger: silentLogger,
      validateResults: true,
    });
    handles.push(core);
    const window = (windowId = 'w1'): Window => {
      const [client, server] = createMemoryPair();
      core.connect(server);
      const events: Window['events'] = [];
      const rpc = createCoreClient(client, { windowId, validateResults: true });
      for (const event of WATCHED) rpc.on(event, (payload: unknown) => events.push({ event, payload }));
      return {
        client: rpc,
        events,
        of: (event) => events.filter((e) => e.event === event).map((e) => e.payload) as never,
      };
    };
    return { core, store, folder, window, ...window() };
  };
}
