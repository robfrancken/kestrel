import { isSuiteError, toSuiteError } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';
import {
  createCoreServer,
  createMainClient,
  createMainServer,
  createMemoryPair,
  electronPortTransport,
  type CoreHandlers,
  type CoreServer,
  type MainClient,
  type RpcTransport,
} from '@suite/rpc';

import { createJobManager } from './jobs';
import { killLeftovers } from './jobs/tracked';
import { createRuntime } from './runtime';
import { runtimeInternals } from './runtime/internals';
import { closeHooks, releaseOriginHooks } from './runtime/lifecycle';
import { migrateConfirmTags } from './runtime/migrate-confirm-tags';
import { useManagedRuntimes } from './runtimes';
import { startCaptureInstall } from './capture/php/install';
import { cleanPartial } from './runtimes/managed';
import { startSnapshots } from './snapshots/service';
import { loadExternalDrivers, type ExternalDrivers } from './external-drivers';
import { currentPlatform } from './external-drivers/discovery';
import { cleanUpPlugins, configurePlugins, createPluginService, trustOf } from './plugins';
import { createDriverRegistry, loadBuiltinDrivers } from './server/drivers';
import { createEventBus } from './server/events';
import { collectHandlers, loadHandlerModules, toRpcHandlers } from './server/handlers';
import { createFileLogger, type LogLevel } from './server/logger';
import { pathGrantsOf, savedGrantsOf, sqlFilesOf } from './files';
import {
  FILE_GRANT_RESULT_MESSAGE,
  fileGrantMessage,
  parentPortTransport,
  windowPortMessage,
  type ParentPortLike,
} from './server/ports';
import { startMcpBridge, type McpBridge, type McpBridgeOptions } from './mcp-bridge';
import {
  artifactOriginOf,
  configureRegistry,
  registryKeysOf,
  registryOf,
  type RegistryTestOptions,
} from './plugins/registry';
import type { CorePaths, CoreServices, EventBus, Logger, OriginPort } from './services';
import { openStore } from './store';
import type { AppStore, StoreChange } from './store/types';
import { syncOf } from './sync';
import { customId, themesDir } from './themes/paths';
import { createThemesService, registerThemes } from './themes/service';
import { watchThemes } from './themes/watch';

type ChangeEvent = 'connections.changed' | 'savedQueries.changed';
/** The broadcast each store change gives (settings have settings.changed of their own). */
const CHANGE_EVENTS: Partial<Record<StoreChange, ChangeEvent>> = {
  connections: 'connections.changed',
  groups: 'connections.changed',
  secrets: 'connections.changed',
  savedQueries: 'savedQueries.changed',
  savedQueryFolders: 'savedQueries.changed',
};
export interface StartCoreOptions {
  /** `process.parentPort` in the utility process. null in tests, which connect windows with `connect()`. */
  parentPort: ParentPortLike | null;
  paths: CorePaths;
  /** Default 'info'. */
  logLevel?: LogLevel;
  /** Test seams: replace the store, drivers, logger or main client. */
  store?: AppStore;
  drivers?: DriverDescriptor[];
  logger?: Logger;
  main?: MainClient;
  /** Validate every result against the catalog (spec 02 §4.5: tests only). */
  validateResults?: boolean;
  /** Test seams for the MCP bridge (WP 5.18). */
  mcp?: McpBridgeOptions;
  /**
   * WP 5.2, test-only: the driver registry's keys and a loopback origin for artifacts (the fake registry's). Never a
   * setting: main passes them only in a test build that isn't packaged (plan §3.10, approval change 6).
   */
  plugins?: RegistryTestOptions;
}

export interface CoreHandle {
  readonly services: CoreServices;
  /** Serves the RPC API to one window over `transport`. The parent port does this for each window port it gets. */
  connect(transport: RpcTransport): OriginPort;
  /** Disconnects every window and closes the store. */
  close(): void;
}

/**
 * ROB-121: how long calls wait at start for the saved-path seed and sweep. A saved path on a hung mount can hold the
 * seed up for much longer; calls are served after this while it carries on.
 */
export const SEED_WAIT_MS = 10_000;

/** `handlers`, each answering only once `ready` has settled. */
function after(ready: Promise<void>, handlers: CoreHandlers): CoreHandlers {
  const gated: Record<string, unknown> = {};
  for (const [method, handler] of Object.entries(handlers) as [string, (...args: never[]) => unknown][])
    gated[method] = async (...args: never[]) => {
      await ready;
      return handler(...args);
    };
  return gated;
}

/** A `main.*` client for a core with no main process (tests): every call answers UNSUPPORTED. */
function detachedMainClient(): MainClient {
  const [client, server] = createMemoryPair();
  createMainServer({ handlers: {} }).connect(server);
  return createMainClient(client);
}

/**
 * Starts the core (spec 01 §2.2): wires the services, discovers the handlers and drivers, and serves the RPC API to
 * every window port the main process hands over.
 */
export function startCore(options: StartCoreOptions): CoreHandle {
  const { paths, parentPort } = options;
  const logger =
    options.logger ?? createFileLogger({ logsDir: paths.logsDir, level: options.logLevel ?? 'info' });
  const main =
    options.main ?? (parentPort ? createMainClient(parentPortTransport(parentPort)) : detachedMainClient());
  let server: CoreServer | null = null;
  let mcp: McpBridge | null = null;
  const bus = createEventBus(() => server);
  const store = options.store ?? openStore(paths);
  // WP 5.1: drivers from outside {brand} in <dataDir>/drivers, listed beside the built-in ones (or the test's).
  const builtins = options.drivers ?? loadBuiltinDrivers();
  // Its external drivers join once the registry service exists, below: discovery then asks the install records.
  const drivers = createDriverRegistry(builtins);
  let external: ExternalDrivers | null = null;
  const base = {
    store,
    main,
    drivers,
    events: {
      ...bus,
      // WP 5.18: a Project's links decide what an MCP client sees, so the bridge hears when they change. The safety
      // ladder (review of #433) reaches it through the store's change hook below, whoever wrote it.
      broadcast(event, payload) {
        bus.broadcast(event, payload);
        if (event === 'projects.changed') mcp?.projectsChanged();
      },
    } satisfies EventBus,
    logger,
    paths,
  };
  // WP 5.20 plan §3.8: every writer of connections, groups, their secrets, saved queries and their folders tells every
  // window, once per tick however many rows one call wrote. WP 5.18 (review of #427): a write can retag a connection
  // as protected, and (review of #496) a settings write can change the safety ladder, also when sync imports it
  // straight into the store, so the bridge checks access again after either.
  const pending = new Set<ChangeEvent>();
  const offChanges = store.onChange((what) => {
    if (what === 'connections' || what === 'settings') mcp?.changed();
    const event = CHANGE_EVENTS[what];
    if (event === undefined) return;
    if (pending.size === 0)
      queueMicrotask(() => {
        // Taken before broadcasting, so a broadcast that throws can't leave the set stuck and silence later writes.
        const names = [...pending];
        pending.clear();
        for (const name of names) base.events.broadcast(name, {});
      });
    pending.add(event);
  });
  // Once per data folder: protection.confirmTags becomes rungs of the safety ladder (suite principles §4.2).
  const migrated = migrateConfirmTags(base.store);
  if (migrated.changed.length > 0)
    logger.info('Folded protection.confirmTags into safety.ladder', { tags: migrated.changed });
  const withRuntime = { ...base, ...createRuntime(base) };
  const services: CoreServices = {
    ...withRuntime,
    jobs: createJobManager({ ...withRuntime, notifications: runtimeInternals(withRuntime).notifications }),
  };

  // ROB-121: once per data folder, the paths saved connections and servers hold become grants (the seed); then grants
  // no saved record holds any more go. Calls wait for both, so the first connect finds its grants, but at most
  // SEED_WAIT_MS: a saved path on a hung mount mustn't stall the app. The seed and sweep go on after that, so the
  // seed's list is fixed here, before any call can be served: a path saved by a call never joins it (the security
  // review of #115). A store error here stops the start rather than leave the list to a later one.
  const savedGrants = savedGrantsOf(services);
  savedGrants.snapshotSeed();
  const seeded = (async () => {
    try {
      const added = await savedGrants.seed();
      // A path left on the list to retry holds the sweep back until a later start, as a seed that fails does.
      if (base.store.savedPathGrants.pendingSeed().length > 0) return;
      const dropped = savedGrants.sweep();
      if (added > 0 || dropped > 0) logger.info('Saved-path grants seeded and swept', { added, dropped });
    } catch (error) {
      logger.warn('Seeding or sweeping the saved-path grants failed', {
        code: isSuiteError(error) ? error.code : undefined,
      });
    }
  })();
  const ready = new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      logger.warn('Serving calls before the saved-path seed is done', { waitedMs: SEED_WAIT_MS });
      resolve();
    }, SEED_WAIT_MS);
    timer.unref();
    void seeded.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });

  // Sites Phase 3 plan §3.1.3: detection lists the runtimes installed from the manifest under this data folder, after
  // the host's own, so `code` finds a PHP on a machine with none.
  useManagedRuntimes(paths.dataDir);
  // And what an install or a removal left half-done (review of #331), before anything can start a new one.
  void cleanPartial(paths.dataDir).catch((error: unknown) =>
    logger.warn('Removing half-finished runtime installs failed', {
      code: (error as NodeJS.ErrnoException | null)?.code,
    }),
  );
  // WP 5.19 plan §3.4.1: the children a killed core left running (cloud tunnels' tools, external driver hosts), each
  // only while it is still that process. In the background: on Windows each identity is a PowerShell call. The rows
  // are read now, before any call can start a new child.
  void killLeftovers({ tracked: store.trackedProcesses, platform: process.platform, logger }).catch(
    (error: unknown) =>
      logger.warn('Killing the processes a previous run left behind failed', {
        code: isSuiteError(error) ? error.code : (error as NodeJS.ErrnoException | null)?.code,
      }),
  );
  // Capture and snapshot design §4.3 (WP 13.20c): the capture hook's PHP files, written afresh from the bundle at every
  // start, since a site's code runs as the user and could have changed them; sites checks them again before each use.
  void startCaptureInstall(paths.dataDir).catch((error: unknown) =>
    logger.warn('Writing the capture hook’s PHP files failed', {
      code: (error as NodeJS.ErrnoException | null)?.code,
    }),
  );
  // Capture and snapshot design §11 (WP 13.19a): the snapshot sweep, now and every hour.
  startSnapshots(services);
  // WP 5.18: the MCP bridge, back on if the user left it on.
  mcp = startMcpBridge(services, options.mcp);
  // WP 5.2: the driver registry's test-only keys and artifact origin, before any call is served.
  configureRegistry(services, options.plugins);
  // WP 5.1, WP 5.2: drivers from outside {brand} in <dataDir>/drivers. Only an installed, trusted version runs
  // (plugins/trust-check.ts); what an interrupted install left is removed first.
  cleanUpPlugins(paths.dataDir, store);
  const trust = trustOf({
    records: store.pluginInstalls,
    registry: registryOf(services),
    keys: registryKeysOf(services),
  });
  external = loadExternalDrivers({
    dataDir: paths.dataDir,
    builtins,
    logger,
    tracked: store.trackedProcesses,
    trust,
  });
  drivers.setExternal(external.descriptors);
  configurePlugins(
    services,
    createPluginService({
      store,
      events: services.events,
      main,
      logger,
      dataDir: paths.dataDir,
      gate: runtimeInternals(services).egress,
      registry: registryOf(services),
      keys: registryKeysOf(services),
      external,
      drivers,
      builtins: builtins.map((descriptor) => descriptor.info),
      pathGrants: pathGrantsOf(services),
      platform: currentPlatform(),
      trust,
      artifactOrigin: artifactOriginOf(services),
    }),
  );

  // Drops links to targets deleted while the app was closed, and watches the Projects open in a window.
  const projects = runtimeInternals(services).projects;
  projects.start();
  // Applies timeline.retention once per start; appends prune their Project as they go.
  runtimeInternals(services).timeline.pruneAll();

  // WP 5.20 plan §3.6: sync, when the user turned it on (off by default: no watcher, no file, no run).
  const sync = syncOf(services);
  void ready.then(() =>
    sync
      .start()
      .catch((error: unknown) =>
        logger.warn('Starting sync failed', { code: isSuiteError(error) ? error.code : undefined }),
      ),
  );

  // Custom themes (theming design §5): the themes folder, watched for edits made outside the app.
  const themes = createThemesService({ paths, logger, events: base.events });
  registerThemes(services, themes);
  const themesWatcher = watchThemes(themesDir(paths), (stem) => {
    themes
      .refresh(stem)
      .then((reason) => {
        if (reason !== null) base.events.broadcast('themes.changed', { id: customId(stem), reason });
      })
      .catch((error: unknown) =>
        logger.warn('Reading a changed theme file failed', {
          theme: stem,
          code: isSuiteError(error) ? error.code : undefined,
        }),
      );
  });

  const handlers = collectHandlers(loadHandlerModules());
  server = createCoreServer({
    handlers: after(ready, toRpcHandlers(handlers, services)),
    validateResults: options.validateResults ?? false,
    toError(error) {
      if (!isSuiteError(error)) {
        logger.error('A handler threw a non-SuiteError', {
          name: error instanceof Error ? error.name : typeof error,
          message: error instanceof Error ? error.message : undefined,
        });
      }
      return toSuiteError(error);
    },
  });
  const rpc = server;

  /**
   * Serves one window; when its port closes, releases its prompts, its hold on open connections and whatever the
   * applets run for it.
   */
  const serve = (transport: RpcTransport): OriginPort => {
    const origin = rpc.connect(transport);
    transport.onClose?.(() => {
      void releaseOriginHooks(services, origin);
      runtimeInternals(services)
        .releaseOrigin(origin)
        .catch((error: unknown) =>
          logger.warn('Releasing a closed window failed', {
            connection: origin.id,
            code: isSuiteError(error) ? error.code : undefined,
          }),
        );
    });
    return origin;
  };

  const onParentMessage = (event: {
    data: unknown;
    ports: Parameters<typeof electronPortTransport>[0][];
  }): void => {
    const handOver = windowPortMessage(event.data);
    const [port] = event.ports;
    if (handOver && port) {
      const origin = serve(electronPortTransport(port));
      logger.info('Window connected', { connection: origin.id, windowId: handOver.windowId });
    }
    // ROB-89, ROB-99, ROB-121: answered once recorded, also when it failed (the file then needs the dialog again), so
    // main never waits longer than the grant takes.
    const grant = fileGrantMessage(event.data);
    if (grant) {
      const { access, paths } = grant;
      const recorded =
        access === 'sql'
          ? sqlFilesOf(services).grant(paths)
          : access === 'database' || access === 'key' || access === 'project' || access === 'sync'
            ? savedGrants.grant(access, paths)
            : pathGrantsOf(services).grant(access, paths);
      recorded
        .catch((error: unknown) =>
          logger.warn('Recording chosen files failed', {
            access,
            code: isSuiteError(error) ? error.code : undefined,
          }),
        )
        .finally(() => parentPort?.postMessage({ type: FILE_GRANT_RESULT_MESSAGE, id: grant.id }));
    }
  };
  parentPort?.on('message', onParentMessage);
  logger.info('Core started', {
    drivers: services.drivers.list().map((d) => d.engine),
    handlers: handlers.size,
  });

  return {
    services,
    connect: serve,
    close() {
      parentPort?.off('message', onParentMessage);
      offChanges();
      sync.close();
      closeHooks(services);
      // The process exits right after this (core-entry.ts), so no driver gets a graceful stop: each one's stdin ends
      // and its process group is killed now (review of #493, H2). Idle stops stay graceful.
      external?.killAll();
      projects.close();
      themesWatcher.close();
      themes.close();
      rpc.close();
      main.close();
      services.store.close();
    },
  };
}
