import { brand } from '@suite/brand';
import {
  suiteError,
  SuiteErrorException,
  type DriverCapabilities,
  type DriverInfo,
  type SuiteError,
} from '@suite/contracts';
import type { ConnectParams, DriverDescriptor, DriverSession, ServerInfo } from '@suite/driver-api';
import type { DialectProfile, ManifestEngine, WireConnectParams } from '@suite/driver-api/protocol';

import type { ProtocolClient } from '../client';
import { BUILDER_TIMEOUT_MS, CANCEL_TIMEOUT_MS, OPEN_GRACE_MS } from '../limits';
import type { SecretSet } from '../secrets';
import { createProfileDialect } from './dialect';
import { createRemoteSession, type RemoteSession } from './session';
import { parseExternalUrl } from './url';

// An external engine as an ordinary DriverDescriptor (WP 5.1 §3.4.1). Listing it needs no process: its info, URL
// parsing and dialect come from the manifest. Connecting opens the relay, adds the session's secrets to the driver's
// redaction set, and sends `session.open`; the answer is checked before anything uses it. A session claims no feature
// its manifest doesn't, keeps the manifest's lexer, and, for a remote host, reached the database through the relay.

/** The loopback relay a session's driver connects through (PR 3 opens it; PR 6 wires it). */
export interface RelayHandle {
  host: string;
  port: number;
  /** Sockets the relay accepted so far. */
  accepted(): number;
  /** The last upstream failure, EGRESS_DENIED included. */
  lastError(): SuiteError | null;
  close(): Promise<void>;
}

/** Opens a session's relay; null when none is needed (a Unix socket or a loopback host, which the gate exempts). */
export type RelayOpener = (params: ConnectParams) => Promise<RelayHandle | null>;

/** What the adapter needs from a driver's host (PR 6's DriverHost implements it). */
export interface DriverHostHandle {
  /** The driver's protocol client, after its handshake; starts the process when it isn't running. */
  client(): Promise<ProtocolClient>;
  state(): { unavailable: DriverInfo['unavailable'] | null };
  /** Whether the handshake said the engine has `introspect.tables`. */
  bulkTables(engine: string): boolean;
  secrets: SecretSet;
}

/** The optional DriverDescriptor methods protocol 1.0 carries, each behind its feature. */
type AdminMethod =
  | 'explainPlan'
  | 'processList'
  | 'locks'
  | 'serverStatus'
  | 'serverVariables'
  | 'principals'
  | 'currentAccount'
  | 'privileges';

/** The wire's copy of the params: no socket factory or fetch; behind a relay, its address, and the real host. */
function wireParams(params: ConnectParams, relay: RelayHandle | null): WireConnectParams {
  const upstream =
    relay && params.host !== null && params.port !== null ? { host: params.host, port: params.port } : null;
  return {
    host: relay ? relay.host : params.host,
    port: relay ? relay.port : params.port,
    socketPath: params.socketPath,
    user: params.user,
    password: params.password,
    database: params.database,
    file: params.file,
    ssl: { ...params.ssl, servername: params.ssl.servername ?? upstream?.host ?? null },
    options: { ...params.options },
    readOnly: params.readOnly,
    applicationName: params.applicationName,
    connectTimeoutMs: params.connectTimeoutMs,
    statementTimeoutMs: params.statementTimeoutMs,
    upstream,
  };
}

export function createExternalDescriptor(
  engine: ManifestEngine,
  host: DriverHostHandle,
  meta: { driverId: string; version: string },
  deps: { openRelay: RelayOpener },
): DriverDescriptor {
  const id = engine.info.engine;
  const manifestFeatures = new Set(engine.info.capabilities.features ?? []);
  /** What each session's `session.open` answered, by the server object it gave. */
  const answered = new WeakMap<ServerInfo, { capabilities: DriverCapabilities; profile: DialectProfile }>();
  const sessions = new WeakMap<DriverSession, RemoteSession>();

  const remoteOf = (session: DriverSession): RemoteSession => {
    const found = sessions.get(session);
    if (!found)
      throw suiteError('INVALID_INPUT', `This session isn’t one of the ${engine.info.displayName} driver’s`);
    return found;
  };

  function createDialect(server: ServerInfo | null) {
    const profile = (server && answered.get(server)?.profile) ?? engine.profile;
    const wireServer = server && {
      version: server.version,
      versionNumber: server.versionNumber,
      flavor: server.flavor,
    };
    const builder = async <T>(run: (client: ProtocolClient) => Promise<T>): Promise<T> =>
      run(await host.client());
    const timeout = { timeoutMs: BUILDER_TIMEOUT_MS };
    const base = { engine: id, server: wireServer };
    return createProfileDialect(
      id,
      profile,
      {
        select: (query) =>
          builder(
            async (client) => (await client.request('dialect.select', { ...base, query }, timeout)).sql,
          ),
        count: (query) =>
          builder(async (client) => (await client.request('dialect.count', { ...base, query }, timeout)).sql),
        rowChanges: (input) =>
          builder(
            async (client) =>
              (await client.request('dialect.rowChanges', { ...base, input }, timeout)).statements,
          ),
        structure: (op, current) =>
          builder((client) => client.request('dialect.structure', { ...base, op, current }, timeout)),
      },
      host.secrets.redact,
      host.secrets.holds,
    );
  }

  async function connect(params: ConnectParams, signal: AbortSignal): Promise<DriverSession> {
    const relay = await deps.openRelay(params);
    const release = host.secrets.add([params.password, params.ssl.key]);
    const cleanUp = (): void => {
      release();
      void relay?.close();
    };
    try {
      const client = await host.client();
      const opened = await client.request(
        'session.open',
        { engine: id, params: wireParams(params, relay) },
        {
          timeoutMs: params.connectTimeoutMs + OPEN_GRACE_MS,
          signal,
          onLate: (late) =>
            void client.request('session.close', { sessionId: late.sessionId }).catch(() => undefined),
        },
      );
      const closeIt = () =>
        void client.request('session.close', { sessionId: opened.sessionId }).catch(() => undefined);
      const extra = (opened.capabilities.features ?? []).filter((feature) => !manifestFeatures.has(feature));
      if (extra.length > 0) {
        client.violation(`A session claims features its manifest doesn’t: ${extra.join(', ')}`);
        throw suiteError('CONNECTION_LOST', 'The driver broke the protocol and was stopped', {
          data: { reason: 'protocol' },
        });
      }
      if (opened.profile && opened.profile.sqlToolsDialect !== engine.profile.sqlToolsDialect) {
        client.violation('A session profile names another lexer than its manifest');
        throw suiteError('CONNECTION_LOST', 'The driver broke the protocol and was stopped', {
          data: { reason: 'protocol' },
        });
      }
      if (relay && relay.accepted() === 0) {
        closeIt();
        throw suiteError(
          'CONNECTION_REFUSED',
          `The ${engine.info.displayName} driver didn’t connect through ${brand.name}’s network gate`,
        );
      }
      const server: ServerInfo = { ...opened.server };
      answered.set(server, {
        capabilities: { ...opened.capabilities },
        profile: opened.profile ?? engine.profile,
      });
      const session = createRemoteSession({
        client,
        sessionId: opened.sessionId,
        server,
        backendId: opened.backendId,
        bulkTables: host.bulkTables(id),
        databaseSwitchInSession: opened.capabilities.databaseSwitchInSession,
        schemas: opened.capabilities.schemas,
        release: cleanUp,
      });
      sessions.set(session, session);
      return session;
    } catch (error) {
      cleanUp();
      // The gate refused the database host: that, not the driver's own failure to connect, is what happened.
      const denied = relay?.lastError();
      throw denied ? new SuiteErrorException(denied) : error;
    }
  }

  const descriptor: DriverDescriptor = {
    get info(): DriverInfo {
      const { unavailable } = host.state();
      return {
        ...structuredClone(engine.info),
        icon: id,
        external: { ...meta },
        ...(unavailable ? { unavailable } : {}),
      };
    },
    parseUrl: (url) => parseExternalUrl(url, engine.info),
    createDialect,
    connect,
    async cancel(target) {
      const remote = remoteOf(target);
      await (
        await host.client()
      ).request('session.cancel', { sessionId: remote.sessionId }, { timeoutMs: CANCEL_TIMEOUT_MS });
    },
    capabilitiesFor: (server) =>
      structuredClone(answered.get(server)?.capabilities ?? engine.info.capabilities),
  };

  // The optional admin methods, only for the features the manifest declares (currentAccount comes with principals).
  const admin = descriptor as Required<Pick<DriverDescriptor, AdminMethod>>;
  const session = (target: DriverSession) => ({ sessionId: remoteOf(target).sessionId });
  if (manifestFeatures.has('explainPlan'))
    admin.explainPlan = (target, sql, opts) =>
      remoteOf(target).call('admin.explainPlan', { ...session(target), sql, analyze: opts.analyze }, opts);
  if (manifestFeatures.has('processList'))
    admin.processList = (target, opts) => remoteOf(target).call('admin.processList', session(target), opts);
  if (manifestFeatures.has('locks'))
    admin.locks = (target, opts) => remoteOf(target).call('admin.locks', session(target), opts);
  if (manifestFeatures.has('serverStatus'))
    admin.serverStatus = (target, opts) => remoteOf(target).call('admin.serverStatus', session(target), opts);
  if (manifestFeatures.has('serverVariables'))
    admin.serverVariables = (target, kind, opts) =>
      remoteOf(target).call('admin.serverVariables', { ...session(target), kind }, opts);
  if (manifestFeatures.has('principals')) {
    admin.principals = (target, opts) => remoteOf(target).call('admin.principals', session(target), opts);
    admin.currentAccount = (target, opts) =>
      remoteOf(target).call('admin.currentAccount', session(target), opts);
  }
  if (manifestFeatures.has('privileges'))
    admin.privileges = (target, scope, opts) =>
      remoteOf(target).call('admin.privileges', { ...session(target), scope }, opts);
  return descriptor;
}
