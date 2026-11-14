import { readFile as readFileFromDisk } from 'node:fs/promises';

import {
  isSuiteError,
  cloudConflict,
  suiteError,
  SuiteErrorException,
  toSuiteError,
  type ConnectionConfig,
  type ConnectionDraft,
  type ConnectionInfo,
  type ConnectionState,
  type SuiteError,
  type TestResult,
} from '@suite/contracts';
import type { DriverDescriptor, DriverSession } from '@suite/driver-api';
import type { EgressGate } from '@suite/egress';

import { cloudAuthHint } from '../auth/errors';
import { connectionOwner, EGRESS_REASONS, endpointRules, standingGrant } from '../egress';
import type {
  ConnectionManager,
  DriverRegistry,
  EventBus,
  InternalSessionKey,
  Logger,
  MainClient,
  OriginPort,
  SafetyGate,
} from '../services';
import type { SavedPathGrants } from '../files/saved-grants';
import { createCloudTunnels } from '../tunnels/cloud-tunnels';
import { refuseCloudProblems } from '../tunnels/validate';
import type { AppStore } from '../store/types';
import { cloudSignIn, signInRules } from './cloud-session';
import { requireConnectionFiles } from './connection-files';
import { ConnectionRuntime, notOpenError, type RuntimeConnector } from './connection-runtime';
import { registerInternals } from './internals';
import { withEndpoint } from './endpoint';
import { effectiveLevel } from './levels';
import { createManagedSession, type RuntimeSession } from './managed-session';
import { readOnlyStatements } from './session-read-only';
import { buildConnectParams } from './params';
import {
  createPreConnectCredentials,
  maskError,
  preConnectRunDeps,
  RERUN_GUARD_MS,
  type PreConnectSeams,
} from './pre-connect';
import type { PromptManager } from './prompts';
import { seal, unseal } from './sealed';
import type { RuntimeSecretBroker } from './secrets';
import { refuseSshRouteConflict, serverRouteSecret, withServerRoute } from './server-route';
import type { SshApi } from './ssh-api';
import { createSessionOpener } from './startup';
import { createConnectionTester } from './test-connection';
import { createTunnelOpener } from './tunnel';

export interface ConnectionManagerDeps {
  store: AppStore;
  secrets: RuntimeSecretBroker;
  drivers: DriverRegistry;
  events: EventBus;
  logger: Logger;
  prompts: PromptManager;
  ssh: SshApi;
  /** The core's egress gate (suite principles §3.2): every socket a connection opens comes from it. */
  egress: EgressGate;
  /** `brand.name`; sent to the server as the client's application name. */
  applicationName: string;
  /** Main's native dialog, which approves a new or changed pre-connect command (database 1.x amendment 2). */
  main: MainClient;
  /** The safety gate, which startup statements go through (database 1.x §7.3). */
  safety: SafetyGate;
  /** ROB-121: the files the user chose for each use; an open and a test touch only those (connection-files.ts). */
  savedGrants: SavedPathGrants;
  readFile?: (path: string) => Promise<string>;
  /** Test seams for the pre-connect command. */
  preConnect?: PreConnectSeams;
}

/** The manager plus what the runtime's handlers and later slices need. */
export interface RuntimeConnectionManager extends ConnectionManager {
  open(connectionId: string, origin: OriginPort, signal?: AbortSignal): Promise<ConnectionInfo>;
  test(draft: ConnectionDraft, origin: OriginPort, signal?: AbortSignal): Promise<TestResult>;
  session(
    connectionId: string,
    key: InternalSessionKey,
    opts?: { database?: string | null },
  ): Promise<RuntimeSession>;
  invalidate(connectionId: string): void;
  connectionState(connectionId: string): { state: ConnectionState; error: SuiteError | null };
  releaseOrigin(origin: OriginPort): Promise<void>;
  /** Ends a connection's runtime for every window that holds it (WP 5.20: sync deleted it); none open is fine. */
  closeEverywhere(connectionId: string): Promise<void>;
  /** The open runtime of a connection; NOT_FOUND when it isn't open. */
  ready(connectionId: string): ConnectionRuntime;
  /**
   * The connection was edited to reach another endpoint, or deleted (suite principles §3.2): its egress rules end now,
   * unless an open runtime still works on them; then they end when it closes.
   */
  forgetEndpoint(connectionId: string): void;
  maxSessions(): number;
  /**
   * The server's ids of the app's own sessions on the server `connectionId` reaches: its runtime's, open or opening,
   * and those of every other open connection with the same server key (WP 5.10, review of #198).
   */
  appBackendIds(connectionId: string): Set<string>;
  debugState(): unknown[];
}

const hopSecret = (hop: number, kind: 'password' | 'passphrase') =>
  kind === 'password' ? (`sshPassword:${hop}` as const) : (`sshPassphrase:${hop}` as const);

/**
 * The connection manager (spec 01 §4.1, 02 §6.3): one runtime per open connection, shared by every window that
 * opened it and closed when the last one lets go.
 */
/**
 * Rejects a cloud tunnel with SSH, or cloud sign-in with a password-printing pre-connect command or without TLS (WP 4.1,
 * `cloudConflict`), as INVALID_INPUT with `data: { reason, field }`. `connections.save`, `.test` and `.open` (on the
 * stored row) check it first, then `refuseCloudProblems`.
 */
export function refuseCloudConflict(draft: Parameters<typeof cloudConflict>[0]): void {
  const conflict = cloudConflict(draft);
  if (conflict)
    throw suiteError('INVALID_INPUT', conflict.message, {
      data: { reason: conflict.reason, field: conflict.field },
    });
}

/**
 * Refuses the cloud sign-in this core can't honour yet (WP 5.19 §3.8): Google Cloud SQL IAM and Redshift IAM (B10,
 * 2.74.0, until their implementation lands), as UNSUPPORTED with `data: { reason: 'auth' }`. Ignoring one would send
 * the stored password instead. Everything else, RDS IAM on an engine it doesn't sign in to (Redshift) included, is
 * refused earlier by `cloudConflict` and `cloudProblems`. Open and test call it before anything runs.
 */
export function refuseUnsupportedCloud(config: Pick<ConnectionConfig, 'auth'>): void {
  if (config.auth?.kind === 'gcpCloudSqlIam' || config.auth?.kind === 'awsRedshiftIam')
    throw suiteError('UNSUPPORTED', 'This version can’t sign in to this connection this way yet', {
      data: { reason: 'auth' },
    });
}

/** MySQL and MariaDB tools would get a token on their command line or in a file: refused in 5.19 (approval change 6). */
const TOOLS_WITHOUT_TOKENS = new Set(['mysql', 'mariadb']);

export function createConnectionManager(deps: ConnectionManagerDeps): RuntimeConnectionManager {
  const { store, secrets, drivers, events, logger, egress } = deps;
  const readFile = deps.readFile ?? ((path: string) => readFileFromDisk(path, 'utf8'));
  const runtimes = new Map<string, ConnectionRuntime>();
  const opening = new Map<string, Promise<ConnectionInfo>>();
  const openTunnel = createTunnelOpener(deps);
  const cloudTunnels = createCloudTunnels({ store, main: deps.main, logger });
  const tester = createConnectionTester({ ...deps, readFile, cloudTunnels });

  const settings = () => store.settings.get();
  const maxSessions = (): number => settings()['connections.maxSessions'];

  const configOf = (connectionId: string): ConnectionConfig => {
    const config = store.connections.get(connectionId);
    if (!config) throw suiteError('NOT_FOUND', `Connection ${connectionId} not found`);
    return config;
  };

  const ready = (connectionId: string): ConnectionRuntime => {
    const runtime = runtimes.get(connectionId);
    if (!runtime?.info || (runtime.state !== 'ready' && runtime.state !== 'reconnecting')) {
      if (!runtime) configOf(connectionId);
      throw notOpenError(connectionId);
    }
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
    previous: ConnectionRuntime | undefined,
  ): Promise<ConnectionInfo> => {
    const runtime = new ConnectionRuntime({ config, descriptor, events, logger });
    // Windows that held a connection which then failed still hold the reopened one.
    for (const held of previous?.origins ?? []) runtime.origins.add(held);
    runtime.origins.add(origin.id);
    runtimes.set(config.id, runtime);
    const controller = new AbortController();
    runtime.abortOpen = () => controller.abort();
    const attempt = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    /** After every wait: stop if the last window let go meanwhile, so nothing connects for nobody. */
    const stillWanted = (): void => {
      if (controller.signal.aborted || runtimes.get(config.id) !== runtime)
        throw suiteError('CANCELLED', 'The connection was closed while it was opening');
    };
    // The connection's rules (suite principles §3.2): registered just before it connects, replaced on each open,
    // revoked when it's changed or deleted.
    const grant = standingGrant(egress, connectionOwner(config.id), 'database');
    try {
      if (previous) await previous.shutdown();
      runtime.setState('opening');
      runtime.openerWindowId = origin.windowId;
      // ROB-121: the tunnel, every session's params and the tools' endpoint use the files the user chose for it, by
      // their real paths, for this whole connection life.
      // 2.55.0: a Server's route stands in for the connection's own hops (NOT_FOUND once the Server is gone).
      const files = await requireConnectionFiles(
        withServerRoute(config, store.servers),
        deps.savedGrants,
        descriptor.info,
      );
      runtime.config = files;
      stillWanted();
      // Database 1.x §7.1 "When it runs": the pre-connect command runs first, before SSH, once per opening (this
      // config is the one for the whole connection life); closing the window cancels it.
      const credentials = config.preConnect
        ? createPreConnectCredentials(config, {
            ...preConnectRunDeps(deps, descriptor.info.defaultPort),
            logger,
          })
        : null;
      runtime.preConnect = credentials;
      if (credentials) {
        runtime.setState('preConnecting');
        await credentials.ensure({ signal: attempt, windowId: origin.windowId });
        stillWanted();
      }
      /** The credentials when the command's output signs in (output 'password' or 'credentials'). */
      const signIn = credentials?.signsIn ? credentials : null;
      const hops = files.ssh?.hops ?? [];
      const socketFactory = () => egress.socket(grant.purpose(EGRESS_REASONS.database));
      const cloudSecret = () => secrets.get(config.id, 'cloudSecret', origin, attempt);
      // WP 5.19 §3.7: one rule set per open, in one `allow` (each replaces the last): Entra's host joins the endpoint's,
      // the cloud tunnel's hosts or the first hop's.
      const alsoAllow = signInRules(config.auth);
      if (files.tunnel) {
        runtime.setState('tunnelConnecting');
        const prepared = await cloudTunnels.prepare({
          tunnel: files.tunnel,
          connectionId: config.id,
          windowId: origin.windowId,
          signal: attempt,
          secret: cloudSecret,
          socket: socketFactory,
          waitMs: settings()['connections.connectTimeoutSeconds'] * 1000,
          onEvent: (event) => runtime.onTunnelEvent(event),
          noteHosts: (hosts) => {
            for (const host of hosts) egress.noteUse(host, grant.purpose(EGRESS_REASONS.tunnel));
          },
        });
        if (prepared.warning) {
          logger.warn('An old Session Manager plugin gets the session token in its argv', {
            connectionId: config.id,
          });
          runtime.setState('tunnelConnecting', prepared.warning);
        }
        grant.allow([...prepared.hosts, ...alsoAllow], EGRESS_REASONS.tunnel);
        stillWanted();
        // The tunnel lives as long as the connection; an open cancelled before it's up stops it.
        const life = new AbortController();
        const stop = () => life.abort();
        attempt.addEventListener('abort', stop, { once: true });
        runtime.tunnelLife = life;
        try {
          runtime.tunnel = await prepared.open(life.signal);
        } finally {
          attempt.removeEventListener('abort', stop);
        }
        stillWanted();
      } else if (hops.length > 0) {
        const opened = await openTunnel({
          config: files,
          connectionId: config.id,
          descriptor,
          origin,
          grant,
          alsoAllow,
          signal: attempt,
          getSecret:
            serverRouteSecret(secrets, files, origin, attempt) ??
            ((hop, kind) => secrets.get(config.id, hopSecret(hop, kind), origin, attempt)),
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
        runtime.tunnel = opened.tunnel;
        runtime.hostKeyFailure = () => opened.hostKeyFailure();
        stillWanted();
      }
      // Captured once: a connection with a tunnel never falls back to connecting directly.
      const tunnel = runtime.tunnel;
      if ((hops.length > 0 || files.tunnel) && !tunnel) throw suiteError('CANCELLED', 'The tunnel is gone');
      if (!tunnel)
        grant.allow(
          [...endpointRules(files, descriptor.info.defaultPort), ...alsoAllow],
          EGRESS_REASONS.database,
        );
      // No redirect is followed: a 307 or 308 would send the statement again, to wherever it points.
      const gatedFetch = (url: string, init: RequestInit) =>
        egress.fetch(url, init, grant.purpose(EGRESS_REASONS.database), { redirect: 'error' });
      // WP 5.19 §3.5: a cloud sign-in mints its first token now, and the background refresh keeps the next one ready.
      const tokens = config.auth
        ? cloudSignIn(
            { store, main: deps.main, egress, logger },
            {
              // Under the mint's own signal: a background refresh's read ends when the token is forgotten.
              secret: (signal) => secrets.get(config.id, 'cloudSecret', origin, signal),
              grant,
              defaultPort: descriptor.info.defaultPort,
              windowId: origin.windowId,
            },
          )
        : null;
      runtime.tokens = tokens;
      if (tokens) {
        runtime.setState('signingIn');
        await tokens.token(config, { origin, signal: attempt });
        tokens.watch(config.id, config);
        stillWanted();
      }
      runtime.setState('connecting');
      // §7.1: while the command provides the password, the stored one is kept but never read (so never asked for).
      if (!signIn && !tokens) {
        runtime.password = seal(await secrets.get(config.id, 'dbPassword', origin, attempt));
        stillWanted();
      }
      const level = effectiveLevel(config, settings());
      // The level as it is now: a connection switched to read-only while open reaches its sessions (SAFE-3).
      const readOnlyNow = (): boolean =>
        effectiveLevel(store.connections.get(config.id) ?? config, settings()).level === 'readOnly';
      /**
       * Who a connect signs in as now, and the command's values among them (masked in its errors). A credentials user
       * is for this connection life only, never saved (§7.5).
       */
      const signInNow = async (
        signal: AbortSignal,
      ): Promise<{ user: string | null; password: string | null; output: string[] }> => {
        if (tokens) {
          // Reused, or refreshed already by the watch: a connect rarely waits on the CLI.
          const token = unseal((await tokens.token(config, { origin: null, signal })).value);
          return { user: config.user, password: token, output: [token ?? ''] };
        }
        if (!signIn) return { user: config.user, password: unseal(runtime.password), output: [] };
        const [user, password] = [signIn.user(), signIn.password()];
        return { user: user ?? config.user, password, output: [user ?? '', password ?? ''] };
      };
      const paramsFor = (database: string | null, as: Awaited<ReturnType<typeof signInNow>>) =>
        buildConnectParams(
          { ...files, database, user: as.user },
          {
            password: as.password,
            endpoint: tunnel ? { host: tunnel.localHost, port: tunnel.localPort } : null,
            readOnly: readOnlyNow(),
            settings: settings(),
            applicationName: deps.applicationName,
            readFile,
            socketFactory,
            fetch: gatedFetch,
            ...(tokens && config.auth ? { cloudToken: config.auth.kind as 'awsRdsIam' | 'azureEntra' } : {}),
          },
        );
      /** The errors the driver itself raised: only its AUTH_FAILED is the server refusing a token (review of #522, 3). */
      const fromDriver = new WeakSet<object>();
      /** One connect; its error never names the command's user or repeats its password (§7.4 row 9). */
      const connectOnce = async (database: string | null, signal: AbortSignal): Promise<DriverSession> => {
        const as = await signInNow(signal);
        let driver: DriverSession;
        try {
          driver = await descriptor.connect(await paramsFor(database, as), signal);
        } catch (error) {
          const masked = maskError(
            withEndpoint(
              error,
              { ...config, port: config.port ?? descriptor.info.defaultPort },
              tunnel !== null,
            ),
            as.output,
          );
          if (typeof masked === 'object' && masked !== null) fromDriver.add(masked);
          throw masked;
        }
        // One of the app's own from here on, its startup SQL still to run (WP 5.10, review of #198).
        runtime.track(driver);
        return driver;
      };
      /** A refused token's error, its message kept, with §3.9's hint (review of #522, 2). */
      const hinted = (error: unknown): SuiteErrorException => {
        const hint = cloudAuthHint(config.auth, config.engine);
        return new SuiteErrorException({ ...toSuiteError(error), ...(hint ? { hint } : {}) });
      };
      const refusedByServer = (error: unknown): boolean =>
        typeof error === 'object' &&
        error !== null &&
        fromDriver.has(error) &&
        isSuiteError(error) &&
        error.code === 'AUTH_FAILED';
      /** §3.8 step 8: when a cloud token was last minted again after the server refused one. */
      let remintedAt: number | null = null;
      /**
       * §7.1: a token that expired since the last run is renewed once, by another session's re-run if one produced
       * newer values meanwhile, then the connect is retried once. §3.8 step 8: a cloud token the server refused is
       * minted again once and retried once, at most once per 30 s; then it's the server's. A sign-in's own refusal
       * (Entra's) keeps its own hint and isn't retried.
       */
      const connect = async (database: string | null, signal: AbortSignal): Promise<DriverSession> => {
        const runs = signIn?.runs;
        try {
          return await connectOnce(database, signal);
        } catch (error) {
          if (tokens) {
            if (!refusedByServer(error)) throw error;
            if (remintedAt !== null && Date.now() - remintedAt < RERUN_GUARD_MS) throw hinted(error);
            remintedAt = Date.now();
            tokens.invalidate(config.id);
            try {
              return await connectOnce(database, signal);
            } catch (retried) {
              throw refusedByServer(retried) ? hinted(retried) : retried;
            }
          }
          if (!signIn || !isSuiteError(error) || error.code !== 'AUTH_FAILED') throw error;
          const renewed = signIn.runs !== runs || (await signIn.rerunAfterAuthFailure(runtime.laterRun()));
          if (!renewed) throw error;
          return connectOnce(database, signal);
        }
      };
      const connector: RuntimeConnector = {
        readOnly: readOnlyNow,
        params: async (database) => paramsFor(database, await signInNow(new AbortController().signal)),
        // §7.3: the startup SQL runs on every session the runtime opens; a failure on meta fails this opening.
        openSession: createSessionOpener({
          config,
          descriptor,
          store,
          safety: deps.safety,
          events,
          connect,
          readOnly: readOnlyNow,
        }),
      };
      runtime.connector = connector;
      const metaReadOnly = readOnlyNow();
      const driver = await connector.openSession('meta', config.database, attempt);
      runtime.capabilities = descriptor.capabilitiesFor(driver.server);
      const meta = createManagedSession({
        connectionId: config.id,
        key: 'meta',
        database: config.database,
        schema: null,
        driver,
        connect: () => connector.openSession('meta', config.database, new AbortController().signal),
        createDialect: (server) => descriptor.createDialect(server),
        events,
        readOnly: readOnlyNow,
        readOnlyStatements: readOnlyStatements(config.engine),
        initialReadOnly: metaReadOnly,
      });
      runtime.adopt(meta);
      stillWanted();
      const currentSchema = await driver.currentSchema();
      runtime.info = {
        connectionId: config.id,
        engine: config.engine,
        serverVersion: driver.server.version,
        serverVersionNumber: driver.server.versionNumber,
        currentDatabase: await driver.currentDatabase(),
        currentSchema,
        capabilities: runtime.capabilities,
        safety: level,
        secretStorageWeak: await storageWeak(),
      };
      stillWanted();
      store.connections.touch(config.id);
      runtime.abortOpen = null;
      runtime.setState('ready');
      logger.info('Connection opened', { connectionId: config.id, engine: config.engine });
      return runtime.info;
    } catch (error) {
      const wanted = !controller.signal.aborted && runtimes.get(config.id) === runtime;
      const failure = wanted
        ? toSuiteError(error, 'Opening the connection failed')
        : toSuiteError(suiteError('CANCELLED', 'The connection was closed while it was opening'));
      logger.warn('Opening a connection failed', { connectionId: config.id, code: failure.code });
      runtime.abortOpen = null;
      await runtime.shutdown();
      if (wanted) {
        runtime.origins.clear();
        runtime.setState('error', undefined, failure);
      }
      throw new SuiteErrorException(failure);
    }
  };

  /** Releases a window's hold; the last one closes the connection, aborting an open still in flight. */
  const close = async (connectionId: string, origin: OriginPort): Promise<void> => {
    const runtime = runtimes.get(connectionId);
    if (!runtime) {
      configOf(connectionId);
      return;
    }
    runtime.origins.delete(origin.id);
    if (runtime.origins.size > 0) return;
    await shutDown(connectionId, runtime);
  };

  /** Stops a runtime no window holds any more, and ends the egress grant it worked on. */
  const shutDown = async (connectionId: string, runtime: ConnectionRuntime): Promise<void> => {
    runtimes.delete(connectionId);
    runtime.abortOpen?.();
    await runtime.shutdown();
    // Nothing connects for it any more: its next open registers what its configuration needs then.
    standingGrant(egress, connectionOwner(connectionId), 'database').end();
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
        // Rows saved since 2.14.0 never passed these (WP 5.19, approval change 3).
        refuseSshRouteConflict(config);
        refuseCloudConflict(config);
        refuseCloudProblems(config);
        refuseUnsupportedCloud(config);
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new SuiteErrorException(toSuiteError(error)));
      }
      const existing = runtimes.get(connectionId);
      if (existing?.info && (existing.state === 'ready' || existing.state === 'reconnecting')) {
        existing.origins.add(origin.id);
        return Promise.resolve(existing.info);
      }
      const inFlight = opening.get(connectionId);
      if (inFlight) {
        // The joining window holds the connection from now, so another window closing doesn't abort it.
        runtimes.get(connectionId)?.origins.add(origin.id);
        return inFlight;
      }
      const previous = existing?.state === 'error' ? existing : undefined;
      const attempt = doOpen(config, descriptor, origin, signal, previous).finally(() =>
        opening.delete(connectionId),
      );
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

    async test(draft, origin, signal) {
      refuseSshRouteConflict(draft);
      refuseCloudConflict(draft);
      refuseCloudProblems(draft);
      refuseUnsupportedCloud(draft);
      return tester.test(draft, origin, signal);
    },

    async session(connectionId, key, opts = {}) {
      const runtime = ready(connectionId);
      const database = opts.database === undefined ? runtime.selectedDatabase(key) : opts.database;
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
      const saved = configOf(connectionId);
      if (saved.auth && TOOLS_WITHOUT_TOKENS.has(saved.engine))
        throw suiteError(
          'UNSUPPORTED',
          'Backup, restore, snapshots and copies can’t sign in to MySQL or MariaDB with a cloud token yet',
          {
            hint: 'Use a password user for backups, or run them from the cloud console.',
            data: { reason: 'auth' },
          },
        );
      const opensHere = !manager.info(connectionId);
      if (opensHere) await manager.open(connectionId, origin);
      const runtime = ready(connectionId);
      const { config, tunnel, descriptor } = runtime;
      // Database 1.x §7.1: backup and restore tools can't retry a sign-in, so they get freshly produced credentials
      // (an opening just produced them).
      const signIn = runtime.preConnect?.signsIn ? runtime.preConnect : null;
      if (signIn && !opensHere) await signIn.fresh(runtime.laterRun());
      const host = tunnel ? tunnel.localHost : (config.host ?? 'localhost');
      const port = tunnel ? tunnel.localPort : (config.port ?? descriptor.info.defaultPort);
      // The tool (pg_dump, mysqldump) connects from its own process, so the ledger lists it here (suite principles
      // §3.2); a host nothing allows is refused like any socket.
      if ((tunnel || (config.socketPath === null && config.file === null)) && port !== null)
        egress.noteUse(
          { host, port, protocol: 'tcp' },
          { applet: 'database', reason: EGRESS_REASONS.tool, source: connectionOwner(connectionId) },
        );
      // WP 5.19 approval change 6: a tool can't retry a sign-in either, so it gets a token with life left (Postgres
      // tools read it from PGPASSWORD, as a password).
      const token = runtime.tokens
        ? unseal((await runtime.tokens.token(config, { origin, signal: new AbortController().signal })).value)
        : null;
      return {
        host,
        // Through a tunnel the tool connects to its local end but checks TLS against the server's own name (review of
        // #522, 5): libpq takes that as PGHOST with PGHOSTADDR set to the local end.
        tlsHost: tunnel && config.host !== null && !config.host.startsWith('/') ? config.host : null,
        port: tunnel ? tunnel.localPort : config.port,
        socketPath: tunnel ? null : config.socketPath,
        user: signIn?.user() ?? config.user,
        password: runtime.tokens ? token : signIn ? signIn.password() : unseal(runtime.password),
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

    async closeEverywhere(connectionId) {
      const runtime = runtimes.get(connectionId);
      if (!runtime) return;
      runtime.origins.clear();
      await shutDown(connectionId, runtime);
    },

    async releaseOrigin(origin) {
      deps.prompts.cancelForOrigin(origin);
      for (const [connectionId, runtime] of [...runtimes])
        if (runtime.origins.has(origin.id)) await close(connectionId, origin);
    },

    ready,
    forgetEndpoint(connectionId) {
      const state = runtimes.get(connectionId)?.state;
      if (state === undefined || state === 'error' || state === 'closed')
        egress.revokeOwner(connectionOwner(connectionId));
    },
    maxSessions,
    appBackendIds(connectionId) {
      const key = ready(connectionId).serverKey();
      const ids = new Set<string>();
      for (const runtime of runtimes.values())
        if (runtime.serverKey() === key) for (const id of runtime.ownBackendIds()) ids.add(id);
      return ids;
    },
    debugState: () => [...runtimes.values()].map((r) => r.debugState()),
  };
  registerInternals(manager, deps.prompts, deps.ssh, egress, cloudTunnels);
  return manager;
}
