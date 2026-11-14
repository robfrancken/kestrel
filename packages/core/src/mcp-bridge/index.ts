import {
  isSuiteError,
  type McpActivity,
  type McpLauncher,
  type McpSource,
  type McpStatus,
} from '@suite/contracts';

import { runtimeInternals } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import type { CoreServices } from '#core/services';
import { createActivityLog } from './activity';
import { DATABASE_HANDLERS } from './database';
import { DEPLOY_HANDLERS } from './deploy';
import {
  bridgeEndpoint,
  bridgeFolder,
  clearStaleSocket,
  hostFacts,
  removeEndpoint,
  restrictSocket,
  type BridgeEndpoint,
  type HostFacts,
} from './endpoint';
import { BRIDGE_HANDLERS, bridgeCallHandlers, type BridgeMethodHandlers } from './handlers';
import { MONITOR_HANDLERS } from './monitor';
import { REVIEW_HANDLERS } from './review';
import { projectForRoot, toolsFor, visibleConnections, writable } from './scope';
import { SITES_HANDLERS } from './sites';
import { startBridgeServer, type BridgeClient, type BridgeServer } from './server';
import { randomSecret, removeTokenFile, writeTokenFile } from './token';

export type { BridgeMethodHandlers } from './handlers';

// WP 5.18 plan §3.1: the MCP bridge, which the core serves on a local socket or named pipe only while the user has it
// on. Off means nothing exists: no socket, no pipe, no bridge.json, not even one a crash or a failed start left. Each
// start, and each rotation, makes a new token; a rotation and turning it off disconnect every client. Access, sources,
// the Project's links and protection are read again on every call; when they change, a running call that can no
// longer see its connection, or a write that can no longer write to it, is cancelled, and each proven client is told
// when its tools change. When Projects change, each proven client's Project is found again from its folder, and a
// client whose Project is now another one is disconnected, so it proves again in its new scope (#435's follow-up).

/** What main worked out, and test seams. */
export interface McpBridgeOptions {
  /** How a client starts `suite-mcp` on this computer (plan §3.6), from main; none in tests and the browser. */
  launcher?: McpLauncher | null;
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
  /**
   * Sources, links or a saved connection changed (scope or protection, review of #427): calls that can no longer see
   * their connection are cancelled, and each proven client whose tools differ is told.
   */
  changed(): void;
  /** Projects changed: as `changed`, then each client whose folder is now in another Project is disconnected. */
  projectsChanged(): void;
  activity(limit?: number): McpActivity[];
  /** Stops at once; the core is closing. */
  close(): void;
}

const HANDSHAKE_MS = 5000;
const bridges = new WeakMap<CoreServices, McpBridge>();

interface Running {
  endpoint: BridgeEndpoint;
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
      launcher: options.launcher ?? null,
    };
  };
  const announce = (): McpStatus => {
    const now = status();
    events.broadcast('mcp.changed', now);
    return now;
  };

  const stillAllowed = (client: BridgeClient, connectionId: string, writes: boolean): boolean =>
    visibleConnections(services, client.info?.project ?? null).some(
      (v) => v.config.id === connectionId && (!writes || writable(v)),
    );

  const { handlers, calls } = bridgeCallHandlers({
    services,
    activity,
    clientOf: (rpc) => running?.server.client(rpc) ?? null,
    implemented: {
      ...BRIDGE_HANDLERS,
      ...DATABASE_HANDLERS,
      ...REVIEW_HANDLERS,
      ...SITES_HANDLERS,
      ...DEPLOY_HANDLERS,
      ...MONITOR_HANDLERS,
      ...options.handlers,
    },
  });

  async function start(): Promise<void> {
    const endpoint = await bridgeEndpoint(paths.dataDir, host);
    let server: BridgeServer | null = null;
    try {
      await clearStaleSocket(endpoint.path, host);
      token = randomSecret();
      server = await startBridgeServer({
        endpoint: endpoint.path,
        token: () => token,
        handshakeMs: options.handshakeMs ?? HANDSHAKE_MS,
        handlers,
        async accept(client, params) {
          // Before the await, so a client that closes meanwhile has it released in onClose (review of #427).
          releases.set(client, prompts.withoutPrompts(client.origin));
          const project = await projectForRoot(store, params.root, host.platform);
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
      await restrictSocket(endpoint.path, host);
      await writeTokenFile(folder, { v: 1, endpoint: endpoint.path, token, pid: process.pid });
    } catch (error) {
      // What is at the path before listen is someone else's, unless it is in the folder made for this start.
      if (server) await server.close();
      if (server || endpoint.ownFolder !== null) removeEndpoint(endpoint, host);
      throw error;
    }
    running = { endpoint, server };
  }

  /** Each proven client's Project, found again from its folder: one now in another is disconnected, a renamed one kept. */
  async function reresolve(): Promise<void> {
    let renamed = false;
    for (const client of proven()) {
      const project = await projectForRoot(store, client.root, host.platform);
      // Closed meanwhile.
      if (!running || !client.info || !proven().includes(client)) continue;
      if (project?.id !== client.info.project?.id) running.server.disconnect(client);
      else if (project && project.name !== client.info.project?.name) {
        client.info.project = project;
        renamed = true;
      }
    }
    if (renamed) announce();
  }

  function stopNow(): Promise<void> {
    const current = running;
    running = null;
    removeTokenFile(folder);
    if (!current) return Promise.resolve();
    const closed = current.server.close();
    removeEndpoint(current.endpoint, host);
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
            // A bridge that couldn't start is off, so the switch says what is true, and nothing of it is left.
            store.mcp.setEnabled(false);
            removeTokenFile(folder);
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
        const { server, endpoint } = running;
        token = randomSecret();
        try {
          await writeTokenFile(folder, { v: 1, endpoint: endpoint.path, token, pid: process.pid });
        } finally {
          // Even when the file can't be written: no client proven with the old token stays (review of #427).
          server.disconnectAll();
        }
      }),

    accessChanged: () => bridge.changed(),

    changed() {
      calls.revoke(stillAllowed);
      if (!running) return;
      for (const client of proven()) {
        const tools = toolsFor(services, client.info?.project ?? null);
        if (tools.join() !== client.tools.join()) running.server.sendTools(client, tools);
      }
    },

    projectsChanged() {
      bridge.changed();
      // After any start, stop or rotation, and one at a time, so a later change's answer is the one that stays.
      void serial(reresolve).catch((error: unknown) =>
        logger.warn('Finding agents’ Projects again failed', {
          code: isSuiteError(error) ? error.code : undefined,
        }),
      );
    },

    activity: (limit) => activity.list(limit),

    close() {
      void stopNow().catch(() => undefined);
    },
  };

  // Off means no bridge.json, even one a crash left. The bridge comes back on at start when the user left it on, with a
  // new token (Q17). A failure here leaves the switch on, so the next start tries again.
  removeTokenFile(folder);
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
