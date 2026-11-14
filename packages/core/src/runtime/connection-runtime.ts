import {
  suiteError,
  toSuiteError,
  type ConnectionConfig,
  type ConnectionInfo,
  type ConnectionState,
  type DriverCapabilities,
  type SuiteError,
  type ObjectRef,
  type SessionKey,
  type TableStructure,
} from '@suite/contracts';
import type { ConnectParams, Dialect, DriverDescriptor, DriverSession } from '@suite/driver-api';
import type { SshEvent } from '@suite/ssh';

import type { TokenProvider } from '#core/auth/tokens';
import { cloudTunnelOf } from '#core/tunnels/cloud-tunnels';
import type { CloudTunnelEvent, RuntimeTunnel } from '#core/tunnels/supervisor';

import type { EventBus, InternalSessionKey, Logger } from '../services';
import { createManagedSession, type RuntimeSession } from './managed-session';
import type { PreConnectCredentials, RunContext } from './pre-connect';
import type { Sealed } from './sealed';
import { readOnlyStatements } from './session-read-only';

/** What a runtime needs to open driver sessions: params for a database, built from the sealed credentials. */
export interface RuntimeConnector {
  /** The params of now; the query runner's cancel connection connects with them directly, so it runs no startup SQL. */
  params(database: string | null): Promise<ConnectParams>;
  /**
   * A new session's driver (database 1.x §7.3, startup.ts): a connect signed in with the current credentials (after
   * AUTH_FAILED it renews a pre-connect command's output at most once and retries once, §7.1), then the connection's
   * startup SQL, then read-only again at level readOnly. Every session of the runtime opens through it, reconnects
   * included.
   */
  openSession(key: InternalSessionKey, database: string | null, signal: AbortSignal): Promise<DriverSession>;
  /** Whether sessions are read-only now: the connection's effective level, read when it's asked (SAFE-3). */
  readOnly(): boolean;
}

export interface ConnectionRuntimeDeps {
  config: ConnectionConfig;
  descriptor: DriverDescriptor;
  events: EventBus;
  logger: Logger;
}

/**
 * A call on a connection the core doesn't have open (it was closed, or the core restarted). `data.reason` lets a
 * window tell this apart from a missing connection, reopen it and retry the call once (spec 01 §9).
 */
export const notOpenError = (connectionId: string) =>
  suiteError('NOT_FOUND', `Connection ${connectionId} is not open`, {
    hint: 'Open the connection first.',
    data: { reason: 'notOpen', connectionId },
  });

const isTabKey = (key: InternalSessionKey): boolean => key.startsWith('tab:');
const isWindowKey = (key: InternalSessionKey): key is SessionKey => key === 'browse' || isTabKey(key);

/**
 * One open connection (spec 01 §4.1): its state, the optional SSH tunnel, and its sessions keyed by
 * (database, key), with the LRU limit `connections.maxSessions`. The connection manager drives opening and closing.
 */
export class ConnectionRuntime {
  readonly connectionId: string;
  /** The saved connection; once the open checked its files, with their real paths (ROB-121, connection-files.ts). */
  config: ConnectionConfig;
  readonly descriptor: DriverDescriptor;
  state: ConnectionState = 'closed';
  error: SuiteError | null = null;
  /** Origin ids (windows) holding the connection open. */
  readonly origins = new Set<string>();
  /** SSH's tunnel or a cloud tunnel (WP 5.19): its local end never changes while it's open. */
  tunnel: RuntimeTunnel | null = null;
  password: Sealed | null = null;
  /** WP 5.19: the cloud sign-in's tokens for this connection life; forgotten on shutdown. */
  tokens: TokenProvider | null = null;
  /** WP 5.19: a cloud tunnel's life, aborted on shutdown, which also stops a start still in flight. */
  tunnelLife: AbortController | null = null;
  info: ConnectionInfo | null = null;
  capabilities: DriverCapabilities | null = null;
  connector: RuntimeConnector | null = null;
  /** The pre-connect command's credentials for this connection life (database 1.x §7.3); dropped on shutdown. */
  preConnect: PreConnectCredentials | null = null;
  /** The opening window: it parents a later run's confirmation, since sessions have no origin. */
  openerWindowId: string | null = null;
  /** Aborted on shutdown, ending a pre-connect run started after the open (a re-run, a tool's fresh run). */
  private readonly lifetime = new AbortController();
  /** The slot of the meta session opened with the connection, whose dialect is the connection's. */
  private homeSlot: string | null = null;
  private readonly sessions = new Map<string, RuntimeSession>();
  /**
   * Every driver session the connector opened and that is still alive, from the moment it connected: before its
   * startup SQL and before it joins `sessions` (WP 5.10, review of #198: the server activity list's `own`).
   */
  private readonly opened = new Set<DriverSession>();
  private readonly creating = new Map<string, Promise<RuntimeSession>>();
  private readonly structures = new Map<string, Promise<TableStructure>>();
  /** What a window chose for each session key (sessions.configure), re-applied when an evicted session reopens. */
  private readonly selected = new Map<
    InternalSessionKey,
    { database: string | null; schema: string | null }
  >();
  private closing = false;
  /** Aborts the open in flight, when the last window lets go before it finishes. */
  abortOpen: (() => void) | null = null;
  /** Why the tunnel last rejected a host key, for the error state after a failed reconnect. */
  hostKeyFailure: (() => SuiteError | null) | null = null;

  constructor(private readonly deps: ConnectionRuntimeDeps) {
    this.connectionId = deps.config.id;
    this.config = deps.config;
    this.descriptor = deps.descriptor;
  }

  setState(state: ConnectionState, detail?: string, error: SuiteError | null = null): void {
    this.state = state;
    this.error = state === 'error' ? error : null;
    this.deps.events.broadcast('connection.state', {
      connectionId: this.connectionId,
      state,
      error: this.error,
      ...(detail === undefined ? {} : { detail }),
    });
  }

  /**
   * Tunnel events after it is up (spec 01 §4.8): drops and reconnects become connection.state. A cloud tunnel's restart
   * (WP 5.19) has no attempt number; one that closed for good says why.
   */
  onTunnelEvent(event: SshEvent | CloudTunnelEvent): void {
    if (this.state !== 'ready' && this.state !== 'reconnecting') return;
    const cloud = cloudTunnelOf(this.config) !== null;
    if (event.type === 'dropped') this.deps.logger.warn('SSH tunnel dropped', { code: event.error.code });
    if (event.type === 'reconnecting')
      this.setState(
        'reconnecting',
        'attempt' in event
          ? `Reconnecting the SSH tunnel (attempt ${event.attempt})`
          : 'Restarting the cloud tunnel',
      );
    if (event.type === 'reconnected') this.setState('ready');
    if (event.type === 'closed' && !this.closing)
      this.setState(
        'error',
        undefined,
        this.hostKeyFailure?.() ??
          ('error' in event ? event.error : undefined) ??
          toSuiteError(
            suiteError('CONNECTION_LOST', cloud ? 'The cloud tunnel closed' : 'The SSH tunnel closed'),
          ),
      );
  }

  /** Adds the meta session opened during connect. */
  adopt(session: RuntimeSession): void {
    this.homeSlot = this.slot(session.database, session.key);
    this.sessions.set(this.homeSlot, session);
  }

  private get switchesInSession(): boolean {
    return this.capabilities?.databaseSwitchInSession === true;
  }

  private slot(database: string | null, key: InternalSessionKey): string {
    if (this.switchesInSession) return key;
    // A connection saved without a database connects to the server's default (SQLite: `main`): asking for that
    // database by name is asking for the same session, not for a second connection (PERF-2, #62).
    const home = this.config.database === null && database === this.info?.currentDatabase ? null : database;
    return `${home ?? ''}\u0000${key}`;
  }

  defaultDatabase(): string | null {
    return this.info?.currentDatabase ?? this.config.database;
  }

  /** The database a window last chose for a session key (sessions.configure), or the default. */
  selectedDatabase(key: InternalSessionKey): string | null {
    const chosen = this.selected.get(key);
    return chosen ? chosen.database : this.defaultDatabase();
  }

  selection(key: InternalSessionKey): { database: string | null; schema: string | null } | null {
    return this.selected.get(key) ?? null;
  }

  select(key: InternalSessionKey, database: string | null, schema: string | null = null): void {
    this.selected.set(key, { database, schema });
  }

  get isClosing(): boolean {
    return this.closing;
  }

  /** A pre-connect run after the open: until the connection closes, confirmed in the opening window. */
  laterRun(): RunContext {
    return { signal: this.lifetime.signal, windowId: this.openerWindowId };
  }

  /** A live session for (database, key), created on first use; switches database in place where the engine can. */
  async session(
    key: InternalSessionKey,
    database: string | null,
    maxSessions: number,
  ): Promise<RuntimeSession> {
    const slot = this.slot(database, key);
    const existing = this.sessions.get(slot);
    if (existing && !existing.isClosed()) {
      if (this.switchesInSession && database !== null && existing.database !== database)
        await existing.useDatabase(database);
      return existing;
    }
    const inFlight = this.creating.get(slot);
    if (inFlight) return inFlight;
    const created = this.create(key, database, maxSessions).finally(() => this.creating.delete(slot));
    this.creating.set(slot, created);
    return created;
  }

  private async create(key: InternalSessionKey, database: string | null, maxSessions: number) {
    await this.makeRoom(maxSessions);
    const connector = this.connector;
    if (!connector) throw notOpenError(this.connectionId);
    // A switching engine connects to the default database, then USEs the one asked for. The startup SQL runs before
    // the window's database and schema are applied below, so the user's explicit choice wins (database 1.x §7.3).
    const connectTo = this.switchesInSession ? this.config.database : database;
    const connect = (): Promise<DriverSession> =>
      connector.openSession(key, connectTo, new AbortController().signal);
    // Read in the same tick as connect() builds its params: the mode this driver has.
    const initialReadOnly = connector.readOnly();
    const driver = await connect();
    const session = createManagedSession({
      connectionId: this.connectionId,
      key,
      database: connectTo,
      schema: await driver.currentSchema().catch(() => null),
      driver,
      connect,
      createDialect: (server) => this.descriptor.createDialect(server),
      events: this.deps.events,
      readOnly: () => connector.readOnly(),
      readOnlyStatements: readOnlyStatements(this.config.engine),
      initialReadOnly,
    });
    try {
      this.assertOpen();
      if (this.switchesInSession && database !== null && database !== connectTo)
        await session.useDatabase(database);
      const chosen = this.selected.get(key);
      if (chosen?.schema && chosen.database === session.database) await session.setSchema(chosen.schema);
      this.assertOpen();
    } catch (error) {
      await session.close();
      throw error;
    }
    this.sessions.set(this.slot(session.database, key), session);
    return session;
  }

  /** A session finished connecting after the connection closed: it must not outlive it. */
  private assertOpen(): void {
    if (this.closing) throw notOpenError(this.connectionId);
  }

  /** At the limit, closes the least recently used idle `tab:` session (never meta, browse, busy or in a transaction). */
  private async makeRoom(maxSessions: number): Promise<void> {
    const live = [...this.sessions.entries()].filter(([, s]) => !s.isClosed());
    if (live.length < maxSessions) return;
    const victim = live
      .filter(([, s]) => isTabKey(s.key) && s.isIdle())
      .sort(([, a], [, b]) => a.lastUsedAt - b.lastUsedAt)[0];
    if (!victim) return;
    const [slot, session] = victim;
    this.sessions.delete(slot);
    await session.close();
    this.broadcastSession(session);
  }

  /** Closes every session with `key` (any database). */
  async closeSession(key: InternalSessionKey, transaction?: 'commit' | 'rollback'): Promise<void> {
    for (const [slot, session] of [...this.sessions]) {
      if (session.key !== key) continue;
      this.sessions.delete(slot);
      await session.close(transaction);
      this.broadcastSession(session);
    }
  }

  /** Notes a driver session the connector just opened (WP 5.10, review of #198). */
  track(driver: DriverSession): void {
    for (const known of this.opened) if (!known.isAlive()) this.opened.delete(known);
    this.opened.add(driver);
  }

  /**
   * The server's ids of the runtime's sessions, in every window (WP 5.10: `own` in the process list): the open ones,
   * and those still opening.
   */
  ownBackendIds(): Set<string> {
    const ids = new Set<string>();
    for (const driver of this.opened) {
      if (!driver.isAlive()) this.opened.delete(driver);
      else if (driver.backendId !== null) ids.add(driver.backendId);
    }
    for (const session of this.sessions.values())
      if (!session.isClosed() && session.driver.backendId !== null) ids.add(session.driver.backendId);
    return ids;
  }

  /**
   * Which server the connection reaches, as far as its settings say: two saved connections with the same key reach
   * the same server, whatever database or user they use (WP 5.10, review of #198).
   */
  serverKey(): string {
    // WP 5.19: a cloud tunnel or sign-in names the server and who reaches it too, so editing either reopens.
    const { engine, host, port, socketPath, file, ssh, tunnel, auth } = this.config;
    return JSON.stringify([engine, host, port, socketPath, file, ssh, tunnel ?? null, auth ?? null]);
  }

  /** The window-visible session with `key`, if open. */
  findSession(key: SessionKey, database?: string | null): RuntimeSession | null {
    if (database !== undefined) {
      const session = this.sessions.get(this.slot(database, key));
      return session && !session.isClosed() ? session : null;
    }
    return [...this.sessions.values()].find((s) => s.key === key && !s.isClosed()) ?? null;
  }

  broadcastSession(session: RuntimeSession): void {
    if (isWindowKey(session.key)) this.deps.events.broadcast('session.state', session.state());
  }

  /** ConnectionManager.dialect: meta's, as its driver session last read its server facts. */
  dialect(): Dialect {
    const meta = this.homeSlot === null ? undefined : this.sessions.get(this.homeSlot);
    if (!meta) throw notOpenError(this.connectionId);
    return meta.dialect();
  }

  structure(ref: ObjectRef, maxSessions: number): Promise<TableStructure> {
    const cacheKey = JSON.stringify([ref.database, ref.schema, ref.name, ref.kind]);
    let cached = this.structures.get(cacheKey);
    if (!cached) {
      cached = this.session('meta', ref.database ?? this.defaultDatabase(), maxSessions)
        .then((meta) =>
          meta.introspect(`Structure of ${ref.schema ? `${ref.schema}.` : ''}${ref.name}`, (i) =>
            i.table(ref),
          ),
        )
        .catch((error: unknown) => {
          this.structures.delete(cacheKey);
          throw error;
        });
      this.structures.set(cacheKey, cached);
    }
    return cached;
  }

  invalidate(): void {
    this.structures.clear();
  }

  /** Closes sessions and the tunnel, and forgets the password and the pre-connect output (ending a run in flight). */
  async shutdown(): Promise<void> {
    this.closing = true;
    this.lifetime.abort();
    this.preConnect?.clear();
    this.preConnect = null;
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    this.structures.clear();
    await Promise.all(sessions.map((s) => s.close().catch(() => undefined)));
    for (const session of sessions) this.broadcastSession(session);
    this.tunnelLife?.abort();
    this.tunnelLife = null;
    await this.tunnel?.close().catch(() => undefined);
    this.tunnel = null;
    this.password = null;
    this.tokens?.forget(this.connectionId);
    this.tokens = null;
    this.connector = null;
    this.info = null;
  }

  /** A JSON-safe view for diagnostics and tests. */
  debugState(): Record<string, unknown> {
    return {
      connectionId: this.connectionId,
      state: this.state,
      origins: [...this.origins],
      tunnel: this.tunnel ? { localPort: this.tunnel.localPort } : null,
      password: this.password,
      preConnect: this.preConnect !== null,
      sessions: [...this.sessions.values()].map((s) => s.state()),
      info: this.info,
    };
  }
}
