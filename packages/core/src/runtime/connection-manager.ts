import { readFile as readFileFromDisk } from 'node:fs/promises';

import {
  ftError,
  FtErrorException,
  toFtError,
  type ConnectionConfig,
  type ConnectionDraft,
  type ConnectionInfo,
  type ConnectionState,
  type FtError,
  type TestResult,
} from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';
import type { SshEvent, SshTunnel } from '@suite/ssh';

import type { ConnectionManager, DriverRegistry, EventBus, Logger, OriginPort } from '../services';
import type { AppStore } from '../store/types';
import { ConnectionRuntime } from './connection-runtime';
import { createHostKeyVerifier } from './host-keys';
import { registerInternals } from './internals';
import { effectiveLevel } from './levels';
import { createManagedSession } from './managed-session';
import { buildConnectParams } from './params';
import type { PromptManager } from './prompts';
import { seal, unseal } from './sealed';
import type { RuntimeSecretBroker } from './secrets';
import type { SshApi } from './ssh-api';

export interface ConnectionManagerDeps {
  store: AppStore;
  secrets: RuntimeSecretBroker;
  drivers: DriverRegistry;
  events: EventBus;
  logger: Logger;
  prompts: PromptManager;
  ssh: SshApi;
  /** `brand.name`; sent to the server as the client's application name. */
  applicationName: string;
  readFile?: (path: string) => Promise<string>;
}

/** The manager plus what the runtime's handlers and later slices need. */
export interface RuntimeConnectionManager extends ConnectionManager {
  open(connectionId: string, origin: OriginPort, signal?: AbortSignal): Promise<ConnectionInfo>;
  test(draft: ConnectionDraft, origin: OriginPort, signal?: AbortSignal): Promise<TestResult>;
  invalidate(connectionId: string): void;
  connectionState(connectionId: string): { state: ConnectionState; error: FtError | null };
  releaseOrigin(origin: OriginPort): Promise<void>;
  /** The open runtime of a connection; NOT_FOUND when it isn't open. */
  ready(connectionId: string): ConnectionRuntime;
  maxSessions(): number;
  debugState(): unknown[];
}

/** What opening a tunnel needs; shared by open() and test(). */
export interface TunnelRequest {
  config: Pick<ConnectionConfig, 'ssh' | 'host' | 'port'>;
  connectionId: string | null;
  descriptor: DriverDescriptor;
  origin: OriginPort;
  signal?: AbortSignal;
  onEvent(event: SshEvent): void;
  getSecret(hop: number, kind: 'password' | 'passphrase'): Promise<string | null>;
}

export type TunnelOpener = (request: TunnelRequest) => Promise<SshTunnel>;

/**
 * Opens an SSH tunnel (spec 01 §4.8) with keepalive from settings, host-key trust, and keyboard-interactive and
 * secret prompts to the origin. A rejected host key is reported as the verifier's error (SSH_HOST_KEY_MISMATCH or
 * SSH_HOST_KEY_UNKNOWN) instead of the tunnel's generic one.
 */
export function createTunnelOpener(
  deps: Pick<ConnectionManagerDeps, 'store' | 'ssh' | 'prompts'>,
): TunnelOpener {
  const { store, ssh, prompts } = deps;
  const verifiers = createHostKeyVerifier({ store, ssh, prompts });
  return async (request) => {
    const { origin, signal } = request;
    const verifier = verifiers({
      connectionId: request.connectionId,
      origin,
      ...(signal ? { signal } : {}),
    });
    const settings = store.settings.get();
    const hops = await ssh.resolveHops(request.config.ssh?.hops ?? []);
    try {
      return await ssh.openTunnel({
        hops,
        target: {
          host: request.config.host ?? 'localhost',
          port: request.config.port ?? request.descriptor.info.defaultPort ?? 0,
        },
        keepaliveIntervalMs: settings['connections.sshKeepaliveSeconds'] * 1000,
        keepaliveCountMax: 3,
        readyTimeoutMs: settings['connections.connectTimeoutSeconds'] * 1000,
        verifyHostKey: verifier.verify,
        keyboardInteractive: async (hop, prompt) =>
          (
            await prompts.ask<'keyboardInteractive'>(
              origin,
              { kind: 'keyboardInteractive', connectionId: request.connectionId, hop, ...prompt },
              signal,
            )
          ).answers,
        getSecret: (hop, kind) => request.getSecret(hop, kind),
        onEvent: (event) => request.onEvent(event),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      throw new FtErrorException(verifier.failure() ?? toFtError(error, 'The SSH tunnel failed'));
    }
  };
}

const hopSecret = (hop: number, kind: 'password' | 'passphrase') =>
  kind === 'password' ? (`sshPassword:${hop}` as const) : (`sshPassphrase:${hop}` as const);

/**
 * The connection manager (spec 01 §4.1, 02 §6.3): one runtime per open connection, shared by every window that
 * opened it and closed when the last one lets go.
 */
export function createConnectionManager(deps: ConnectionManagerDeps): RuntimeConnectionManager {
  const { store, secrets, drivers, events, logger } = deps;
  const readFile = deps.readFile ?? ((path: string) => readFileFromDisk(path, 'utf8'));
  const runtimes = new Map<string, ConnectionRuntime>();
  const opening = new Map<string, Promise<ConnectionInfo>>();
  const openTunnel = createTunnelOpener(deps);

  const settings = () => store.settings.get();
  const maxSessions = (): number => settings()['connections.maxSessions'];

  const configOf = (connectionId: string): ConnectionConfig => {
    const config = store.connections.get(connectionId);
    if (!config) throw ftError('NOT_FOUND', `Connection ${connectionId} not found`);
    return config;
  };

  const ready = (connectionId: string): ConnectionRuntime => {
    const runtime = runtimes.get(connectionId);
    if (!runtime?.info || (runtime.state !== 'ready' && runtime.state !== 'reconnecting'))
      throw ftError('NOT_FOUND', `Connection ${connectionId} is not open`, {
        hint: 'Open the connection first.',
      });
    return runtime;
  };

  const storageWeak = async (): Promise<boolean> => {
    try {
      return (await secrets.status()).weak;
    } catch {
      return true;
    }
  };

  const doOpen = async (
    config: ConnectionConfig,
    descriptor: DriverDescriptor,
    origin: OriginPort,
    signal: AbortSignal | undefined,
  ): Promise<ConnectionInfo> => {
    const runtime = new ConnectionRuntime({ config, descriptor, events, logger });
    runtimes.set(config.id, runtime);
    try {
      runtime.setState('opening');
      const hops = config.ssh?.hops ?? [];
      if (hops.length > 0) {
        runtime.tunnel = await openTunnel({
          config,
          connectionId: config.id,
          descriptor,
          origin,
          ...(signal ? { signal } : {}),
          getSecret: (hop, kind) => secrets.get(config.id, hopSecret(hop, kind), origin, signal),
          onEvent: (event) => {
            if (
              event.type === 'hopConnecting' &&
              runtime.state !== 'ready' &&
              runtime.state !== 'reconnecting'
            )
              runtime.setState('sshConnecting', `Hop ${event.hop + 1} of ${hops.length}`);
            else runtime.onTunnelEvent(event);
          },
        });
      }
      runtime.setState('connecting');
      runtime.password = seal(await secrets.get(config.id, 'dbPassword', origin, signal));
      const level = effectiveLevel(config, settings());
      const tunnel = runtime.tunnel;
      const connector = {
        params: (database: string | null) =>
          buildConnectParams(
            { ...config, database },
            {
              password: unseal(runtime.password),
              endpoint: tunnel ? { host: tunnel.localHost, port: tunnel.localPort } : null,
              readOnly: level.level === 'readOnly',
              settings: settings(),
              applicationName: deps.applicationName,
              readFile,
            },
          ),
      };
      runtime.connector = connector;
      const driver = await descriptor.connect(
        await connector.params(config.database),
        signal ?? new AbortController().signal,
      );
      runtime.server = driver.server;
      runtime.capabilities = descriptor.capabilitiesFor(driver.server);
      const meta = createManagedSession({
        connectionId: config.id,
        key: 'meta',
        database: config.database,
        schema: await driver.currentSchema(),
        driver,
        connect: async () =>
          descriptor.connect(await connector.params(config.database), new AbortController().signal),
        events,
      });
      runtime.adopt(meta);
      runtime.info = {
        connectionId: config.id,
        engine: config.engine,
        serverVersion: driver.server.version,
        serverVersionNumber: driver.server.versionNumber,
        currentDatabase: await driver.currentDatabase(),
        currentSchema: await driver.currentSchema(),
        capabilities: runtime.capabilities,
        safety: level,
        secretStorageWeak: await storageWeak(),
      };
      store.connections.touch(config.id);
      runtime.origins.add(origin.id);
      runtime.setState('ready');
      logger.info('Connection opened', { connectionId: config.id, engine: config.engine });
      return runtime.info;
    } catch (error) {
      const failure = toFtError(error, 'Opening the connection failed');
      logger.warn('Opening a connection failed', { connectionId: config.id, code: failure.code });
      await runtime.shutdown();
      runtime.setState('error', undefined, failure);
      throw new FtErrorException(failure);
    }
  };

  const close = async (connectionId: string, origin: OriginPort): Promise<void> => {
    const runtime = runtimes.get(connectionId);
    if (!runtime) {
      configOf(connectionId);
      return;
    }
    runtime.origins.delete(origin.id);
    if (runtime.origins.size > 0 && runtime.info) return;
    runtimes.delete(connectionId);
    await runtime.shutdown();
    runtime.setState('closed');
    logger.info('Connection closed', { connectionId });
  };

  const manager: RuntimeConnectionManager = {
    open(connectionId, origin, signal) {
      let config: ConnectionConfig;
      let descriptor: DriverDescriptor;
      try {
        config = configOf(connectionId);
        descriptor = drivers.get(config.engine);
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new FtErrorException(toFtError(error)));
      }
      const existing = runtimes.get(connectionId);
      if (existing?.info && (existing.state === 'ready' || existing.state === 'reconnecting')) {
        existing.origins.add(origin.id);
        return Promise.resolve(existing.info);
      }
      const inFlight = opening.get(connectionId);
      if (inFlight)
        return inFlight.then((info) => {
          runtimes.get(connectionId)?.origins.add(origin.id);
          return info;
        });
      const attempt = doOpen(config, descriptor, origin, signal).finally(() => opening.delete(connectionId));
      opening.set(connectionId, attempt);
      return attempt;
    },

    close,

    info: (connectionId) => {
      const runtime = runtimes.get(connectionId);
      return runtime?.info && (runtime.state === 'ready' || runtime.state === 'reconnecting')
        ? runtime.info
        : null;
    },

    test: () => Promise.reject(ftError('UNSUPPORTED', 'Testing connections is not wired yet')),

    async session(connectionId, key, opts = {}) {
      const runtime = ready(connectionId);
      const database = opts.database === undefined ? runtime.defaultDatabase() : opts.database;
      return runtime.session(key, database, maxSessions());
    },

    async closeSession(connectionId, key, transaction) {
      const runtime = runtimes.get(connectionId);
      if (!runtime) return;
      await runtime.closeSession(key, transaction);
    },

    dialect: (connectionId) => ready(connectionId).dialect(),

    structure: (ref) => ready(ref.connectionId).structure(ref, maxSessions()),

    async toolEndpoint(connectionId, database, origin) {
      if (!manager.info(connectionId)) await manager.open(connectionId, origin);
      const runtime = ready(connectionId);
      const { config, tunnel } = runtime;
      return {
        host: tunnel ? tunnel.localHost : (config.host ?? 'localhost'),
        port: tunnel ? tunnel.localPort : config.port,
        socketPath: tunnel ? null : config.socketPath,
        user: config.user,
        password: unseal(runtime.password),
        database: database ?? runtime.defaultDatabase(),
        ssl: { ...config.ssl },
      };
    },

    invalidate: (connectionId) => runtimes.get(connectionId)?.invalidate(),

    connectionState(connectionId) {
      configOf(connectionId);
      const runtime = runtimes.get(connectionId);
      return runtime ? { state: runtime.state, error: runtime.error } : { state: 'closed', error: null };
    },

    async releaseOrigin(origin) {
      deps.prompts.cancelForOrigin(origin);
      for (const [connectionId, runtime] of [...runtimes])
        if (runtime.origins.has(origin.id)) await close(connectionId, origin);
    },

    ready,
    maxSessions,
    debugState: () => [...runtimes.values()].map((r) => r.debugState()),
  };
  registerInternals(manager, deps.prompts);
  return manager;
}
