import {
  suiteError,
  SuiteErrorException,
  isSuiteError,
  toSuiteError,
  type ConnectionConfig,
  type ConnectionDraft,
  type ConnectionInfo,
  type ConnectionState,
  type SuiteError,
  type SessionKey,
  type SessionState,
  type TestResult,
  type TestStep,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import { splitStatements, startupProblems } from '@suite/sql-tools';

import { FIXTURE_SSH_HOSTS, PROD_EU_HOST_KEY } from '../fixtures/connections';
import { driverInfo } from '../fixtures/drivers';
import { asMockEngine, SERVER_VERSIONS, sqlDialect } from '../fixtures/engines';
import { schemaKey, type MockServer } from '../fixtures/servers';
import { sleep } from './latency';
import { hashString } from './random';
import { effectiveLevel } from './safety';
import type { MockState } from './state';

// Opening and closing connections, testing drafts, and sessions (spec 01 §4.1, §6 "Connect with SSH").

export interface OpenConnection {
  connectionId: string;
  server: MockServer;
  state: ConnectionState;
  error: SuiteError | null;
  /** Windows holding the connection open (spec 01 §4.1, reference counting). */
  origins: Set<string>;
  info: ConnectionInfo | null;
  sessions: Map<SessionKey, SessionState>;
}

const opening = new WeakMap<MockState, Map<string, Promise<ConnectionInfo>>>();

function hostOf(hop: NonNullable<ConnectionConfig['ssh']>['hops'][number]): { host: string; port: number } {
  const alias = hop.alias === null ? undefined : FIXTURE_SSH_HOSTS.find((h) => h.alias === hop.alias);
  return {
    host: hop.host ?? alias?.hostName ?? hop.alias ?? 'unknown-host',
    port: hop.port ?? alias?.port ?? 22,
  };
}

/** The key a mock SSH host presents: prod-eu's first hop has a fixed one; others derive one from the host name. */
function hostKeyOf(host: string, port: number): { keyType: string; fingerprintSha256: string } {
  if (host === PROD_EU_HOST_KEY.host && port === PROD_EU_HOST_KEY.port) return PROD_EU_HOST_KEY;
  const digest = hashString(`${host}:${port}`).toString(36).padStart(8, '0');
  return { keyType: 'ssh-ed25519', fingerprintSha256: `SHA256:${digest.repeat(5).slice(0, 43)}` };
}

function setState(mock: MockState, open: OpenConnection, state: ConnectionState, detail?: string): void {
  open.state = state;
  if (state !== 'error') open.error = null;
  mock.connectionState(open, detail);
}

function connectionInfo(mock: MockState, connection: ConnectionConfig, server: MockServer): ConnectionInfo {
  const engine = asMockEngine(connection.engine);
  const capabilities = driverInfo(engine)?.capabilities;
  if (!capabilities) throw suiteError('UNSUPPORTED', `No driver for engine "${engine}"`);
  return {
    connectionId: connection.id,
    engine,
    serverVersion: SERVER_VERSIONS[engine].version,
    serverVersionNumber: SERVER_VERSIONS[engine].number,
    currentDatabase: connection.database ?? server.defaultDatabase,
    currentSchema: server.defaultSchema,
    capabilities: structuredClone(capabilities),
    safety: effectiveLevel(mock, connection.id),
    secretStorageWeak: false,
  };
}

async function doOpen(
  mock: MockState,
  connectionId: string,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<ConnectionInfo> {
  const connection = mock.connection(connectionId);
  const server = mock.server(connectionId);
  const open: OpenConnection = mock.open.get(connectionId) ?? {
    connectionId,
    server,
    state: 'closed',
    error: null,
    origins: new Set(),
    info: null,
    sessions: new Map(),
  };
  mock.open.set(connectionId, open);
  const step = (): Promise<void> => sleep(mock.scenario.stepMs, signal);
  try {
    setState(mock, open, 'opening');
    await step();
    const hops = connection.ssh?.hops ?? [];
    for (const [hop, config] of hops.entries()) {
      const { host, port } = hostOf(config);
      setState(mock, open, 'sshConnecting', `Hop ${hop + 1} of ${hops.length}: ${host}`);
      await step();
      const known =
        mock.knownHosts.some((k) => k.host === host && k.port === port) ||
        mock.acceptedHostKeys.has(`${host}:${port}`);
      if (!known) {
        const key = hostKeyOf(host, port);
        const answer = await mock.prompts.ask<'hostKey'>(
          origin,
          { kind: 'hostKey', connectionId, hop, host, port, ...key },
          signal,
        );
        if (answer.decision === 'reject')
          throw suiteError('SSH_HOST_KEY_UNKNOWN', `The host key for ${host} was rejected`, {
            data: { hop },
          });
        if (answer.decision === 'acceptAndSave')
          mock.knownHosts.push({
            id: mock.id(),
            host,
            port,
            ...key,
            addedAt: mock.iso(),
            source: 'suite',
          });
        else mock.acceptedHostKeys.add(`${host}:${port}`);
      }
    }
    const failure = mock.scenario.connectFailures[connectionId];
    if (failure) throw new SuiteErrorException(failure);
    const needsPassword =
      connection.engine !== 'sqlite' &&
      connection.secretPolicy.dbPassword === 'ask' &&
      !connection.storedSecrets.includes('dbPassword');
    if (needsPassword) {
      const answer = await mock.prompts.ask<'secret'>(
        origin,
        {
          kind: 'secret',
          connectionId,
          serverId: null,
          secret: 'dbPassword',
          label: `Password for ${connection.user ?? 'user'}@${connection.host ?? 'localhost'}`,
          canRemember: true,
        },
        signal,
      );
      if (answer.value === null) throw suiteError('PROMPT_CANCELLED', 'No password entered');
      if (answer.remember) connection.storedSecrets = [...connection.storedSecrets, 'dbPassword'];
    }
    setState(mock, open, 'connecting');
    await step();
    open.info = connectionInfo(mock, connection, server);
    connection.lastUsedAt = mock.iso();
    open.origins.add(origin.id);
    setState(mock, open, 'ready');
    return open.info;
  } catch (error) {
    open.error = toSuiteError(error);
    setState(mock, open, 'error');
    open.state = 'error';
    if (isSuiteError(error))
      throw error instanceof SuiteErrorException ? error : new SuiteErrorException(error);
    throw new SuiteErrorException(open.error);
  }
}

/** Opens a connection for a window (spec 02 §5.4). A second window shares the open connection. */
export function openConnection(
  mock: MockState,
  connectionId: string,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<ConnectionInfo> {
  const existing = mock.open.get(connectionId);
  if (existing?.state === 'ready' && existing.info) {
    existing.origins.add(origin.id);
    return Promise.resolve(existing.info);
  }
  const pending = opening.get(mock) ?? new Map<string, Promise<ConnectionInfo>>();
  opening.set(mock, pending);
  const inFlight = pending.get(connectionId);
  if (inFlight) return inFlight.then((info) => (mock.open.get(connectionId)?.origins.add(origin.id), info));
  const promise = doOpen(mock, connectionId, origin, signal).finally(() => pending.delete(connectionId));
  pending.set(connectionId, promise);
  return promise;
}

/** Releases a window's hold; the last one closes the connection, its sessions and results. */
export function closeConnection(mock: MockState, connectionId: string, origin: OriginPort): void {
  mock.connection(connectionId);
  const open = mock.open.get(connectionId);
  if (!open) return;
  open.origins.delete(origin.id);
  if (open.origins.size > 0 && open.state === 'ready') return;
  mock.open.delete(connectionId);
  mock.results.closeForConnection(connectionId);
  open.state = 'closed';
  open.error = null;
  mock.connectionState(open);
}

/** Releases every connection a window held, when its port goes away. */
export function releaseOrigin(mock: MockState, origin: OriginPort): void {
  for (const [connectionId, open] of [...mock.open])
    if (open.origins.has(origin.id)) closeConnection(mock, connectionId, origin);
}

/** Tries a draft without saving it (spec 02 §5.4, connections.test). */
export async function testConnection(
  mock: MockState,
  draft: ConnectionDraft,
  signal: AbortSignal,
): Promise<TestResult> {
  const engine = asMockEngine(draft.engine);
  const steps: TestStep[] = [];
  const failure = draft.id !== undefined ? mock.scenario.connectFailures[draft.id] : undefined;
  const run = async (
    step: TestStep['step'],
    error: SuiteError | null,
    hop?: number,
    message?: string,
  ): Promise<boolean> => {
    await sleep(mock.scenario.stepMs, signal);
    steps.push({
      step,
      ...(hop === undefined ? {} : { hop }),
      status: error ? 'error' : 'ok',
      durationMs: mock.scenario.stepMs,
      ...(error ? { error, message: error.message } : message === undefined ? {} : { message }),
    });
    return error === null;
  };
  const refused =
    draft.host?.includes('invalid') === true
      ? {
          code: 'CONNECTION_REFUSED' as const,
          message: `connect ECONNREFUSED ${draft.host}:${draft.port ?? ''}`,
          retryable: true,
        }
      : null;
  let ok = true;
  // The mock never runs a program: the command as typed is the message, and a command named `fail` fails (§7.3).
  const typed = draft.preConnect;
  if (typed) {
    const program = typed.command.split(/[\\/]/).pop() ?? '';
    const failed =
      program === 'fail'
        ? {
            code: 'TOOL_FAILED' as const,
            message: `${typed.command} exited with code 1`,
            retryable: false,
            data: { phase: 'preConnect' },
          }
        : null;
    ok = await run('preConnect', failed, undefined, [typed.command, ...typed.args].join(' '));
    if (!ok) {
      // Everything after a failed command is skipped, in the order a run would have taken.
      const later: TestStep['step'][] = [
        ...(draft.ssh?.hops ?? []).map(() => 'sshHop' as const),
        'tcp',
        'tls',
        'auth',
        ...(draft.startupSql?.trim() ? (['startup'] as const) : []),
        'ready',
      ];
      for (const step of later) steps.push({ step, status: 'skipped', durationMs: 0 });
      return { ok, steps, serverVersion: null };
    }
  }
  for (const [hop] of (draft.ssh?.hops ?? []).entries()) ok &&= await run('sshHop', null, hop);
  ok &&= await run('tcp', refused);
  if (ok && draft.ssl.mode !== 'disable' && engine !== 'sqlite') ok &&= await run('tls', null);
  else steps.push({ step: 'tls', status: 'skipped', durationMs: 0 });
  if (ok) ok &&= await run('auth', failure ?? null);
  const sql = draft.startupSql?.trim();
  if (ok && sql) {
    const problems = startupProblems(sql, sqlDialect(engine));
    const count = splitStatements(sql, sqlDialect(engine)).length;
    ok &&= await run(
      'startup',
      problems.length > 0
        ? {
            code: 'INVALID_INPUT' as const,
            message: 'Startup SQL may only change session settings or read',
            retryable: false,
            data: { field: 'startupSql', problems },
          }
        : null,
      undefined,
      `${count} ${count === 1 ? 'statement' : 'statements'}`,
    );
  }
  if (ok) ok &&= await run('ready', null);
  return { ok, steps, serverVersion: ok ? SERVER_VERSIONS[engine].version : null };
}

/** A session's state, creating it (closed) on first use. */
export function sessionState(mock: MockState, connectionId: string, sessionKey: SessionKey): SessionState {
  const open = mock.ready(connectionId);
  let state = open.sessions.get(sessionKey);
  if (!state) {
    state = {
      connectionId,
      sessionKey,
      open: false,
      database: open.info?.currentDatabase ?? open.server.defaultDatabase,
      schema: open.server.defaultSchema,
      transaction: 'idle',
      busy: false,
    };
    open.sessions.set(sessionKey, state);
  }
  return state;
}

/** Updates a session and broadcasts `session.state`. */
export function updateSession(
  mock: MockState,
  state: SessionState,
  change: Partial<SessionState>,
): SessionState {
  Object.assign(state, change);
  mock.events.broadcast('session.state', { ...state });
  return state;
}

/** Points a session at a database and schema (spec 02 §5.9). */
export function configureSession(
  mock: MockState,
  params: { connectionId: string; sessionKey: SessionKey; database?: string | null; schema?: string | null },
): SessionState {
  const state = sessionState(mock, params.connectionId, params.sessionKey);
  const { server } = mock.ready(params.connectionId);
  const database =
    params.database === undefined ? state.database : (params.database ?? server.defaultDatabase);
  const model = server.databases.get(database ?? server.defaultDatabase);
  if (!model)
    throw suiteError('DATABASE_NOT_FOUND', `database "${database ?? ''}" does not exist`, {
      engineCode: '3D000',
    });
  const schema =
    params.schema === undefined
      ? database === state.database
        ? state.schema
        : server.defaultSchema
      : params.schema;
  if (schema !== null && !model.schemas.has(schemaKey(schema)))
    throw suiteError('NOT_FOUND', `schema "${schema}" does not exist`, { engineCode: '3F000' });
  return updateSession(mock, state, { open: true, database: model.name, schema });
}
