import { isSuiteError, type McpActivity, type McpSource, type McpStatus } from '@suite/contracts';

import { runtimeInternals } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import type { CoreServices } from '#core/services';
import { createActivityLog } from './activity';
import {
  bridgeEndpoint,
  bridgeFolder,
  clearStaleSocket,
  hostFacts,
  removeSocket,
  restrictSocket,
  type HostFacts,
} from './endpoint';
import { BRIDGE_HANDLERS, bridgeCallHandlers, type BridgeMethodHandlers } from './handlers';
import { projectForRoot, toolsFor, visibleConnections } from './scope';
import { startBridgeServer, type BridgeClient, type BridgeServer } from './server';
import { randomSecret, removeTokenFile, writeTokenFile } from './token';

export type { BridgeMethodHandlers } from './handlers';

// WP 5.18 plan §3.1: the MCP bridge, which the core serves on a local socket or named pipe only while the user has it
// on. Off means nothing exists: no socket, no pipe, no bridge.json. Each start, and each rotation, makes a new token;
// a rotation and turning it off disconnect every client. Access, sources and the Project's links are read again on
// every call, and each proven client is told when its tools change.

/** Test seams. */
export interface McpBridgeOptions {
  host?: HostFacts;
  /** How long a connection has to prove itself; 5 s. */
  handshakeMs?: number;
  /** Replace or add bridge methods (later PRs' handlers, or a test's stand-in). */
  handlers?: BridgeMethodHandlers;
}

export interface McpBridge {
  status(): McpStatus;
  setEnabled(enabled: boolean): Promise<McpStatus>;
  setSource(source: McpSource, enabled: boolean): McpStatus;
  rotate(): Promise<void>;
  /** A connection's access changed: calls that can no longer see it are cancelled, and clients told. */
  accessChanged(connectionId: string): void;
  /** Access, sources or links changed: each proven client whose tools differ is told. */
  changed(): void;
  activity(limit?: number): McpActivity[];
  /** Stops at once; the core is closing. */
  close(): void;
}

const HANDSHAKE_MS = 5000;
const bridges = new WeakMap<CoreServices, McpBridge>();

interface Running {
  endpoint: string;
  server: BridgeServer;
}

function createMcpBridge(services: CoreServices, options: McpBridgeOptions): McpBridge {
  const { store, events, logger, paths } = services;
  const host = options.host ?? hostFacts();
  const folder = bridgeFolder(paths.dataDir);
  const activity = createActivityLog(events);
  const prompts = runtimeInternals(services).prompts;
  let token = '';
  let running: Running | null = null;
  // Starts, stops and rotations run one at a time.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(task: () => Promise<T>): Promise<T> => {
    const next = queue.then(task);
    queue = next.catch(() => undefined);
    return next;
  };
  const releases = new Map<BridgeClient, () => void>();

  const proven = (): BridgeClient[] => running?.server.clients().filter((c) => c.stage === 'ready') ?? [];

  const status = (): McpStatus => {
    const state = store.mcp.state();
    return {
      enabled: state.enabled,
      listening: running !== null,
      clients: proven().flatMap((client) => (client.info ? [{ ...client.info }] : [])),
      sources: { ...state.sources },
      launcher: null,
    };
  };
  const announce = (): McpStatus => {
    const now = status();
    events.broadcast('mcp.changed', now);
    return now;
  };

  const { handlers, calls } = bridgeCallHandlers({
    services,
    activity,
    clientOf: (rpc) => running?.server.client(rpc) ?? null,
    implemented: { ...BRIDGE_HANDLERS, ...options.handlers },
  });

  async function start(): Promise<void> {
    const endpoint = await bridgeEndpoint(paths.dataDir, host);
    await clearStaleSocket(endpoint, host);
    token = randomSecret();
    const server = await startBridgeServer({
      endpoint,
      token: () => token,
      handshakeMs: options.handshakeMs ?? HANDSHAKE_MS,
      handlers,
      async accept(client, params) {
        const project = await projectForRoot(store, params.root, host.platform);
        releases.set(client, prompts.withoutPrompts(client.origin));
        return { project, tools: toolsFor(services, project) };
      },
      onClose(client) {
        releases.get(client)?.();
        releases.delete(client);
        void runtimeInternals(services)
          .releaseOrigin(client.origin)
          .catch(() => undefined);
        if (client.stage === 'ready') announce();
      },
    });
    try {
      await restrictSocket(endpoint, host);
      await writeTokenFile(folder, { v: 1, endpoint, token, pid: process.pid });
    } catch (error) {
      await server.close();
      removeSocket(endpoint, host);
      throw error;
    }
    running = { endpoint, server };
  }

  function stopNow(): Promise<void> {
    const current = running;
    running = null;
    removeTokenFile(folder);
    if (!current) return Promise.resolve();
    const closed = current.server.close();
    removeSocket(current.endpoint, host);
    return closed;
  }

  const bridge: McpBridge = {
    status,

    setEnabled: (enabled) =>
      serial(async () => {
        store.mcp.setEnabled(enabled);
        if (!enabled) await stopNow();
        else if (running === null)
          try {
            await start();
          } catch (error) {
            // A bridge that couldn't start is off, so the switch says what is true.
            store.mcp.setEnabled(false);
            announce();
            throw error;
          }
        return announce();
      }),

    setSource(source, enabled) {
      store.mcp.setSource(source, enabled);
      bridge.changed();
      return announce();
    },

    rotate: () =>
      serial(async () => {
        if (!running) return;
        token = randomSecret();
        await writeTokenFile(folder, { v: 1, endpoint: running.endpoint, token, pid: process.pid });
        running.server.disconnectAll();
      }),

    accessChanged(connectionId) {
      calls.revoke(connectionId, (client) =>
        visibleConnections(services, client.info?.project ?? null).some((v) => v.config.id === connectionId),
      );
      bridge.changed();
    },

    changed() {
      if (!running) return;
      for (const client of proven()) {
        const tools = toolsFor(services, client.info?.project ?? null);
        if (tools.join() !== client.tools.join()) running.server.sendTools(client, tools);
      }
    },

    activity: (limit) => activity.list(limit),

    close() {
      void stopNow().catch(() => undefined);
    },
  };

  // The bridge comes back on at start when the user left it on, with a new token (Q17). A failure here leaves the
  // switch on, so the next start tries again.
  if (store.mcp.state().enabled)
    void serial(start)
      .then(announce)
      .catch((error: unknown) =>
        logger.warn('Starting the agent bridge failed', {
          code: isSuiteError(error) ? error.code : undefined,
        }),
      );
  onLifecycle(services, { close: () => bridge.close() });
  return bridge;
}

/** The core's MCP bridge; `startMcpBridge` makes it at start with any test seams. */
export function mcpBridgeOf(services: CoreServices): McpBridge {
  let bridge = bridges.get(services);
  if (!bridge) {
    bridge = createMcpBridge(services, {});
    bridges.set(services, bridge);
  }
  return bridge;
}

/** At core start: the bridge, started now if the user left it on. */
export function startMcpBridge(services: CoreServices, options: McpBridgeOptions = {}): McpBridge {
  const bridge = createMcpBridge(services, options);
  bridges.set(services, bridge);
  return bridge;
}
