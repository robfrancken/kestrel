import { CORE_METHODS, suiteError, type CoreMethodName } from '@suite/contracts';
import {
  createCoreClient,
  createCoreServer,
  createMemoryPair,
  type CoreClient,
  type OriginPort,
  type RpcTransport,
} from '@suite/rpc';

import { SCENARIOS, type ScenarioName } from '../fixtures/scenarios';
import { releaseOrigin } from './connections';
import type { MockContext, MockHandlerMap } from './define';
import type {} from './glob';
import { sleep } from './latency';
import type { StorageLike } from './persist';
import { MockState, type MockAppletSetup } from './state';

export interface MockCoreOptions {
  /** Fixture set (spec 03 §13). Default 'default'. */
  scenario?: ScenarioName;
  /** `window.localStorage` in a browser, so a reload keeps history, workspace and settings. Default: memory only. */
  storage?: StorageLike | null;
  /** The clock; tests pin it. */
  now?: () => Date;
  /** Validate every result against the catalog (spec 02 §4.5: tests only). */
  validateResults?: boolean;
}

export interface MockCore {
  readonly scenario: ScenarioName;
  /** Everything the mock holds, for tests that need to look inside. */
  readonly state: MockState;
  /** Serves the RPC API to one window over `transport`. */
  connect(transport: RpcTransport): OriginPort;
  /** A typed client connected over an in-memory pair. */
  createClient(options?: { windowId?: string; validateResults?: boolean }): CoreClient;
  /** Disconnects every window and stops timers. */
  close(): void;
}

type HandlerModule = { default?: MockHandlerMap };

/** Merges handler modules; a method registered twice, or not in the catalog, throws (spec 01 §3.2). */
export function collectMockHandlers(
  modules: Record<string, HandlerModule>,
): Map<CoreMethodName, MockHandlerMap[CoreMethodName]> {
  const found = new Map<CoreMethodName, MockHandlerMap[CoreMethodName]>();
  const files = new Map<string, string>();
  for (const [path, module] of Object.entries(modules).sort(([a], [b]) => a.localeCompare(b))) {
    const name = path.split('/').pop() ?? path;
    const applet = /(?:^|\/)applets\/([^/]+)\/handlers\/[^/]+$/.exec(path)?.[1] ?? null;
    const file = applet === null ? name : `applets/${applet}/handlers/${name}`;
    for (const [method, handler] of Object.entries(module.default ?? {})) {
      if (!Object.hasOwn(CORE_METHODS, method))
        throw suiteError('INTERNAL', `Mock handler file ${file} registers unknown method ${method}`);
      if (applet !== null && !method.startsWith(`${applet}.`))
        throw suiteError(
          'INTERNAL',
          `Mock handler file ${file} registers ${method}; applet ${applet} registers only ${applet}.* methods`,
        );
      const name = method as CoreMethodName;
      const previous = files.get(name);
      if (previous)
        throw suiteError('INTERNAL', `Mock method ${method} is registered twice: in ${previous} and ${file}`);
      files.set(name, file);
      found.set(name, handler);
    }
  }
  return found;
}

/** src/handlers/ (shared and the database applet's) and src/applets/<id>/handlers/ (a later applet's `<id>.*` methods, spec 01 §3.3). */
export function loadMockHandlers(): Record<string, HandlerModule> {
  return import.meta.glob<HandlerModule>(['../handlers/*.ts', '../applets/*/handlers/*.ts'], { eager: true });
}

/** Each applet's state set-up, src/applets/<id>/state.ts (spec 01 §3.3: applets register through discovery). */
export function loadMockApplets(): MockAppletSetup[] {
  const modules = import.meta.glob<{ default: MockAppletSetup }>('../applets/*/state.ts', { eager: true });
  return Object.keys(modules)
    .sort()
    .map((path) => modules[path]!.default);
}

/**
 * WP 5.20 (2.47.0): the writers of connections, groups and their secrets, and of saved queries and their folders. Each
 * broadcasts its change event once it succeeds, as the core's writers do, so every window reloads its lists.
 */
const CHANGE_EVENTS: Partial<Record<CoreMethodName, 'connections.changed' | 'savedQueries.changed'>> = {
  'connections.save': 'connections.changed',
  'connections.delete': 'connections.changed',
  'connections.duplicate': 'connections.changed',
  'connections.move': 'connections.changed',
  'connections.importFile': 'connections.changed',
  'connections.external.import': 'connections.changed',
  'groups.save': 'connections.changed',
  'groups.delete': 'connections.changed',
  'groups.reorder': 'connections.changed',
  'savedQueries.save': 'savedQueries.changed',
  'savedQueries.delete': 'savedQueries.changed',
  'savedQueries.move': 'savedQueries.changed',
  'savedQueries.saveFolder': 'savedQueries.changed',
  'savedQueries.deleteFolder': 'savedQueries.changed',
};

/** An in-memory core that implements the whole RPC API (spec 02 §5) and runs in a browser (spec 01 §5.3). */
export function createMockCore(options: MockCoreOptions = {}): MockCore {
  const scenario = SCENARIOS[options.scenario ?? 'default'];
  const state = new MockState({
    scenario,
    storage: options.storage ?? null,
    now: options.now ?? (() => new Date()),
    applets: loadMockApplets(),
  });
  const handlers = collectMockHandlers(loadMockHandlers());
  const rpc: Record<string, unknown> = {};
  for (const [method, handler] of handlers) {
    if (!handler) continue;
    const changes = CHANGE_EVENTS[method];
    rpc[method] = async (params: never, ctx: Pick<MockContext, 'signal' | 'origin' | 'emit'>) => {
      const latency = scenario.latency(state.rng);
      if (latency > 0) await sleep(latency, ctx.signal);
      const result = await (handler as (p: never, c: MockContext) => unknown)(params, {
        ...ctx,
        mock: state,
      });
      if (changes) state.events.broadcast(changes, {});
      return result;
    };
  }
  const server = createCoreServer({
    handlers: rpc,
    validateResults: options.validateResults ?? false,
  });
  state.events = {
    broadcast: (event, payload) => server.broadcast(event, payload),
    toOrigin: (origin, event, payload) => server.toOrigin(origin, event, payload),
  };
  const connect = (transport: RpcTransport): OriginPort => {
    const origin = server.connect(transport);
    transport.onClose?.(() => {
      releaseOrigin(state, origin);
      for (const release of state.lifecycle.released) release(origin);
    });
    return origin;
  };
  return {
    scenario: scenario.name,
    state,
    connect,
    createClient(clientOptions = {}) {
      const [client, serverEnd] = createMemoryPair();
      connect(serverEnd);
      return createCoreClient(client, clientOptions);
    },
    close() {
      state.jobs.stopAll();
      for (const run of state.runs.values()) run.controller.abort();
      for (const close of state.lifecycle.closed) close();
      server.close();
    },
  };
}
