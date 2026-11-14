import {
  cloudConflict,
  endpointData,
  serverHops,
  sshRouteConflict,
  suiteError,
  SuiteErrorException,
  isSuiteError,
  toSuiteError,
  type CloudFieldProblem,
  type ConnectionConfig,
  type ConnectionDraft,
  type ConnectionInfo,
  type ConnectionState,
  type PreConnectCommand,
  type SuiteError,
  type SessionKey,
  type SessionState,
  type SshHop,
  type TestResult,
  type TestStep,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import {
  splitStatements,
  STARTUP_SQL_MAX_STATEMENTS,
  startupProblems,
  tokenize,
  type SqlDialect,
  type StartupProblemReason,
  type StatementRange,
} from '@suite/sql-tools';

import { FIXTURE_SSH_HOSTS, PROD_EU_HOST_KEY } from '../fixtures/connections';
import { driverInfo, driversFor } from '../fixtures/drivers';
import { asMockEngine, serverVersion, sqlDialect } from '../fixtures/engines';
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
  /** Stops an open still in flight: `connections.close` calls it (database 1.x §7.1, "closing it cancels the run"). */
  abortOpen?: (() => void) | null;
}

const opening = new WeakMap<MockState, Map<string, Promise<ConnectionInfo>>>();

type CloudFields = Pick<ConnectionDraft, 'tunnel' | 'auth'>;

/**
 * What a test's tunnel step says it opened, or null without a cloud tunnel: the connection's own, or the Cloud SQL Auth
 * Proxy its Cloud SQL sign-in runs (B10, 2.75.0).
 */
function tunnelLabel({ tunnel, auth }: CloudFields): string | null {
  if (auth?.kind === 'gcpCloudSqlIam') return `Cloud SQL Auth Proxy to ${auth.instance}`;
  if (!tunnel) return null;
  return tunnel.kind === 'kubernetes'
    ? `${tunnel.resource.kind}/${tunnel.resource.name} in ${tunnel.namespace}, port ${tunnel.remotePort}`
    : `${tunnel.target} to ${tunnel.remoteHost}:${tunnel.remotePort}`;
}

/** Whether the sign-in mints a token: Cloud SQL's proxy signs in itself (B10). */
const mintsToken = ({ auth }: CloudFields): boolean => Boolean(auth) && auth?.kind !== 'gcpCloudSqlIam';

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

// Database 1.x §7.1 (WP 10.5). The mock never spawns or asks: a pre-connect command is simulated by its program's base
// name, and startup statements are only recorded in the console.

const programName = (command: string): string => command.split(/[\\/]/).pop() ?? command;

/** Where the mock "finds" a program: an absolute path as typed, a bare name in /usr/local/bin. */
const resolvedProgram = (command: string): string =>
  /^(\/|[A-Za-z]:[\\/])/.test(command) ? command : `/usr/local/bin/${command}`;

const preConnectFailure = (
  code: 'TOOL_FAILED' | 'TIMEOUT' | 'CANCELLED' | 'PROMPT_CANCELLED',
  message: string,
  data: Record<string, unknown> = {},
): SuiteErrorException => suiteError(code, message, { data: { phase: 'preConnect', ...data } });

/**
 * A pre-connect run, as the core's would end: `decline` is declined at the confirmation, `fail` exits with code 1,
 * `wait` runs until its timeout, anything else succeeds after a step. An abort cancels it. Returns the program's path.
 */
async function runPreConnect(
  mock: MockState,
  command: PreConnectCommand,
  signal: AbortSignal,
): Promise<string> {
  const name = programName(command.command);
  if (name === 'decline')
    throw preConnectFailure('PROMPT_CANCELLED', "The pre-connect command wasn't approved");
  try {
    await sleep(name === 'wait' ? command.timeoutSeconds * 1000 : mock.scenario.stepMs, signal);
  } catch {
    throw preConnectFailure('CANCELLED', 'The pre-connect command was cancelled');
  }
  if (name === 'wait')
    throw preConnectFailure('TIMEOUT', `${name} didn't finish within ${command.timeoutSeconds} s`);
  if (name === 'fail')
    throw preConnectFailure('TOOL_FAILED', `${name} failed (exit code 1)`, { exitCode: 1 });
  return resolvedProgram(command.command);
}

/** The statements startup SQL runs, as the startup rule counts them: empty and comment-only pieces don't. */
const startupStatements = (sql: string, dialect: SqlDialect): StatementRange[] =>
  splitStatements(sql, dialect).filter((range) =>
    tokenize(range.text, dialect).some((token) => token.type !== 'whitespace' && token.type !== 'comment'),
  );

const STARTUP_HINT = "Edit the connection's startup SQL";
const STARTUP_REFUSED = 'Startup SQL may only change session settings or read';
/** The core's words for a refused startup statement (runtime/startup.ts), besides the general refusal. */
const STARTUP_REFUSALS: Partial<Record<StartupProblemReason, string>> = {
  disablesReadOnly: "Startup SQL can't turn read-only mode off",
  changesServer: "Startup SQL may change this session's settings only, not the server's",
  switchesDatabase: "Startup SQL can't switch databases; choose the connection's database instead",
  executableComment: "Startup SQL can't contain executable comments (/*! … */ or /*M! … */)",
  backslash:
    "Startup SQL can't contain a backslash on this engine: the server's settings decide whether it escapes a quote",
  unsafeCharset:
    "Startup SQL can't set a character set that breaks the escaping of quotes (big5, cp932, gb18030, gbk or sjis), or one it can't read as a name",
};

/**
 * How the core's Test connection refuses startup SQL: too many statements, or the first refused one, numbered. Like
 * the core, each statement is checked alone, so a backslash is refused in the statement that holds it.
 */
function startupRefusal(sql: string, dialect: SqlDialect): SuiteError | null {
  const statements = startupStatements(sql, dialect);
  if (statements.length > STARTUP_SQL_MAX_STATEMENTS)
    return toSuiteError(
      suiteError('INVALID_INPUT', `Startup SQL may have at most ${STARTUP_SQL_MAX_STATEMENTS} statements`, {
        hint: STARTUP_HINT,
      }),
    );
  for (const [at, range] of statements.entries()) {
    const problem = startupProblems(range.text, dialect)[0];
    if (!problem) continue;
    const reason = STARTUP_REFUSALS[problem.reason] ?? STARTUP_REFUSED;
    return toSuiteError(
      suiteError('READ_ONLY_VIOLATION', `Startup SQL, statement ${at + 1}: ${reason}`, {
        hint: STARTUP_HINT,
      }),
    );
  }
  return null;
}

/** Records a connection's startup statements as one of its sessions opens, each with origin `startup`. */
function logStartup(mock: MockState, connectionId: string, sessionKey: SessionKey | 'meta'): void {
  const connection = mock.connections.get(connectionId);
  const sql = connection?.startupSql ?? '';
  if (!connection || sql.trim() === '') return;
  for (const statement of startupStatements(sql, sqlDialect(asMockEngine(connection.engine))))
    mock.console({
      connectionId,
      sessionKey,
      origin: 'startup',
      sql: statement.text,
      startedAt: mock.iso(),
      durationMs: 1,
      status: 'ok',
      rowCount: null,
      rowsAffected: null,
      error: null,
    });
}

const IPV4_OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]\\d|\\d)';
const IPV4 = new RegExp(`^${IPV4_OCTET}(?:\\.${IPV4_OCTET}){3}$`);

/** Like the Postgres driver's check: a Unix socket, or a host that is this computer as written (never resolved). */
function reachesThisComputer(config: Pick<ConnectionDraft, 'host' | 'socketPath'>): boolean {
  if (config.socketPath !== null) return true;
  const host = (config.host ?? '').toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (host === 'localhost') return true;
  return IPV4.test(host) ? host.startsWith('127.') : host === '::1';
}

/**
 * Like the core (2.55.0): the connection's own hops, or its saved Server's route (the jump hosts, then the Server). A
 * connection with both is INVALID_INPUT, and one whose Server is gone NOT_FOUND: it never connects directly instead.
 */
export function sshHopsOf(mock: MockState, config: Pick<ConnectionDraft, 'ssh' | 'sshServerId'>): SshHop[] {
  const conflict = sshRouteConflict(config);
  if (conflict) throw suiteError('INVALID_INPUT', conflict, { data: { field: 'sshServerId' } });
  if (!config.sshServerId) return config.ssh?.hops ?? [];
  const server = mock.savedServers.get(config.sshServerId);
  if (!server) throw suiteError('NOT_FOUND', `Server ${config.sshServerId} not found`);
  return serverHops(server);
}

/**
 * Like the core's Postgres driver (WP 5.6): an Amazon Redshift connection without TLS goes only to this computer, so
 * to a remote host it is INVALID_INPUT before anything connects. Through an SSH or cloud tunnel the driver connects to
 * the tunnel's local end, which is this computer.
 */
function plaintextRefusal(
  config: Pick<ConnectionDraft, 'engine' | 'host' | 'socketPath' | 'ssl' | 'ssh' | 'sshServerId' | 'tunnel'>,
): SuiteError | null {
  if (config.engine !== 'redshift' || config.ssl.mode !== 'disable') return null;
  if (
    (config.ssh?.hops.length ?? 0) > 0 ||
    config.sshServerId ||
    config.tunnel ||
    reachesThisComputer(config)
  )
    return null;
  return toSuiteError(
    suiteError(
      'INVALID_INPUT',
      `${driverInfo(config.engine)?.displayName ?? config.engine} connections without TLS go only to a server on this computer.`,
      { hint: 'Choose a TLS mode such as verify-full, or connect through an SSH tunnel.' },
    ),
  );
}

function setState(mock: MockState, open: OpenConnection, state: ConnectionState, detail?: string): void {
  open.state = state;
  if (state !== 'error') open.error = null;
  mock.connectionState(open, detail);
}

function connectionInfo(mock: MockState, connection: ConnectionConfig, server: MockServer): ConnectionInfo {
  const { engine } = connection;
  const capabilities = driverInfo(engine, driversFor(mock.scenario))?.capabilities;
  if (!capabilities) throw suiteError('UNSUPPORTED', `No driver for engine "${engine}"`);
  const { version, number } = serverVersion(engine);
  return {
    connectionId: connection.id,
    engine,
    serverVersion: version,
    serverVersionNumber: number,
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
  // Like the core (WP 5.1): a driver listed unavailable can't be connected.
  const unavailable = driverInfo(connection.engine, driversFor(mock.scenario))?.unavailable;
  if (unavailable)
    throw suiteError('UNSUPPORTED', unavailable.message, { data: { reason: unavailable.reason } });
  // Like the core from WP 5.19: a row saved before the cloud checks existed never passed them.
  refuseCloudProblems(connection);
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
  // Closing the connection meanwhile stops the open wherever it waits (the core's abortOpen).
  const controller = new AbortController();
  open.abortOpen = () => controller.abort();
  const attempt = AbortSignal.any([signal, controller.signal]);
  const step = (): Promise<void> => sleep(mock.scenario.stepMs, attempt);
  try {
    setState(mock, open, 'opening');
    await step();
    // §7.1 "When it runs": first, before SSH.
    if (connection.preConnect) {
      setState(mock, open, 'preConnecting');
      await runPreConnect(mock, connection.preConnect, attempt);
    }
    // WP 5.19: a cloud tunnel starts where SSH would (never both: cloudConflict).
    const tunnel = tunnelLabel(connection);
    if (tunnel !== null) {
      setState(mock, open, 'tunnelConnecting', tunnel);
      await step();
    }
    const hops = sshHopsOf(mock, connection);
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
          attempt,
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
    // A command whose output is the password provides it (§7.1).
    // Cloud sign-in mints a token instead (WP 5.19).
    if (connection.auth && mintsToken(connection)) {
      setState(mock, open, 'signingIn', connection.auth.kind);
      await step();
    }
    const needsPassword =
      !connection.auth &&
      connection.engine !== 'sqlite' &&
      (connection.preConnect?.output ?? 'none') === 'none' &&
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
        attempt,
      );
      if (answer.value === null) throw suiteError('PROMPT_CANCELLED', 'No password entered');
      if (answer.remember) connection.storedSecrets = [...connection.storedSecrets, 'dbPassword'];
    }
    setState(mock, open, 'connecting');
    const refused = plaintextRefusal(connection);
    if (refused) throw new SuiteErrorException(refused);
    await step();
    logStartup(mock, connectionId, 'meta');
    open.info = connectionInfo(mock, connection, server);
    connection.lastUsedAt = mock.iso();
    open.origins.add(origin.id);
    open.abortOpen = null;
    setState(mock, open, 'ready');
    return open.info;
  } catch (error) {
    open.abortOpen = null;
    // Closed while opening: the close already reported `closed`.
    if (controller.signal.aborted)
      throw suiteError('CANCELLED', 'The connection was closed while it was opening');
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
  open.abortOpen?.();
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

/**
 * A cloud field's problem, or null: the mock's stand-in for the core's checks (WP 5.19 PR 2's `cloudProblems`). An
 * AWS CLI value also can't start with a file or URL prefix: the CLI would read the file or fetch the URL.
 */
function cloudFieldProblem(value: string, aws = false): CloudFieldProblem['reason'] | null {
  if (value.startsWith('-') || (aws && /^(file|fileb|https?):\/\//i.test(value))) return 'optionLike';
  // eslint-disable-next-line no-control-regex -- control characters are what this refuses
  return /[\u0000-\u001f\u007f]/.test(value) ? 'format' : null;
}

/** Each string field of a cloud tunnel and sign-in, by path (`tunnel.namespace`, `tunnel.resource.name`). */
function cloudFields(value: unknown, path: string): [string, string][] {
  if (typeof value === 'string') return [[path, value]];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) => cloudFields(item, `${path}.${key}`));
}

/**
 * Like the core, on save, test and open: a cloud tunnel with SSH, cloud sign-in with a password-printing command or
 * without TLS (`cloudConflict`), and a cloud field that reads as an option or holds a control character
 * (`cloudField`), are INVALID_INPUT.
 */
export function refuseCloudProblems(
  draft: Pick<ConnectionDraft, 'ssh' | 'tunnel' | 'auth' | 'preConnect' | 'ssl' | 'user'>,
): void {
  const conflict = cloudConflict(draft);
  if (conflict)
    throw suiteError('INVALID_INPUT', conflict.message, {
      data: { reason: conflict.reason, field: conflict.field },
    });
  const problems: CloudFieldProblem[] = [
    ...cloudFields(draft.tunnel, 'tunnel'),
    ...cloudFields(draft.auth, 'auth'),
  ].flatMap(([field, value]) => {
    const reason = cloudFieldProblem(value);
    return reason === null ? [] : [{ field, reason }];
  });
  // RDS IAM signs the connection's user in through the AWS CLI (plan §3.1.4), and Cloud SQL's proxy as it (B10).
  const iamUser =
    (draft.auth?.kind === 'awsRdsIam' || draft.auth?.kind === 'gcpCloudSqlIam') && draft.user !== null
      ? cloudFieldProblem(draft.user, true)
      : null;
  if (iamUser !== null) problems.push({ field: 'user', reason: iamUser });
  if (problems.length > 0)
    throw suiteError('INVALID_INPUT', `${problems[0]?.field ?? 'A cloud field'} isn't valid`, {
      data: { reason: 'cloudField', problems },
    });
}

/**
 * Where a connection sends its secrets, as the core's secretEndpoint: the engine, host, port, socket, TLS mode, each
 * hop's alias, host, port and user, every option the driver doesn't declare as a file (fix/test-secret-endpoint), and
 * the whole cloud tunnel and sign-in (WP 5.19).
 */
function secretEndpoint(
  config: Pick<
    ConnectionDraft,
    'engine' | 'host' | 'port' | 'socketPath' | 'ssl' | 'ssh' | 'sshServerId' | 'options' | 'tunnel' | 'auth'
  >,
): string {
  const files = new Set(
    (driverInfo(config.engine)?.fields ?? []).filter((f) => f.kind === 'file').map((f) => f.key),
  );
  const options = Object.entries(config.options)
    .filter(([key]) => !files.has(`options.${key}`))
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([
    config.engine,
    config.host,
    config.port,
    config.socketPath,
    config.ssl.mode,
    config.ssh?.hops.map((hop) => [hop.alias, hop.host, hop.port, hop.user]) ?? null,
    options,
    config.tunnel ?? null,
    config.auth ?? null,
    // 2.55.0, only when set, as the core's.
    ...(config.sshServerId ? [config.sshServerId] : []),
  ]);
}

/**
 * How a test signs in, as the core's: with the draft's password, its command's output, or the saved connection's own
 * (stored, or asked for while it has none), but that one only while the draft keeps the saved endpoint. `withheld`:
 * the saved one wasn't sent to a moved draft, so the server refuses the sign-in.
 */
async function testPassword(
  mock: MockState,
  draft: ConnectionDraft,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<'ok' | 'withheld'> {
  const saved = draft.id === undefined ? undefined : mock.connections.get(draft.id);
  if (
    !saved ||
    asMockEngine(draft.engine) === 'sqlite' ||
    (draft.preConnect?.output ?? 'none') !== 'none' ||
    draft.secrets?.dbPassword !== undefined
  )
    return 'ok';
  const stored = saved.storedSecrets.includes('dbPassword');
  const asks = saved.secretPolicy.dbPassword === 'ask' && !stored;
  if (secretEndpoint(saved) !== secretEndpoint(draft)) return stored || asks ? 'withheld' : 'ok';
  if (!asks) return 'ok';
  const answer = await mock.prompts.ask<'secret'>(
    origin,
    {
      kind: 'secret',
      connectionId: saved.id,
      serverId: null,
      secret: 'dbPassword',
      label: `Password for ${saved.user ?? 'user'}@${saved.host ?? 'localhost'}`,
      canRemember: true,
    },
    signal,
  );
  if (answer.value === null) throw suiteError('PROMPT_CANCELLED', 'No secret was entered');
  return 'ok';
}

/** Tries a draft without saving it (spec 02 §5.4, connections.test). */
export async function testConnection(
  mock: MockState,
  draft: ConnectionDraft,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<TestResult> {
  const hops = sshHopsOf(mock, draft);
  refuseCloudProblems(draft);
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
          // As the core: the engine's default port when the draft has none.
          data: {
            ...endpointData(
              draft.host,
              draft.port ?? driverInfo(draft.engine, driversFor(mock.scenario))?.defaultPort,
            ),
          },
        }
      : null;
  let ok = true;
  // The mock never runs a program (runPreConnect); everything after a failed command is skipped, in run order.
  const command = draft.preConnect;
  if (command) {
    try {
      const program = await runPreConnect(mock, command, signal);
      steps.push({ step: 'preConnect', status: 'ok', durationMs: mock.scenario.stepMs, message: program });
    } catch (error) {
      if (signal.aborted) throw error;
      const failure = toSuiteError(error);
      steps.push({
        step: 'preConnect',
        status: 'error',
        durationMs: 0,
        message: failure.message,
        error: failure,
      });
      for (const [hop] of hops.entries())
        steps.push({ step: 'sshHop', hop, status: 'skipped', durationMs: 0 });
      const later: TestStep['step'][] = [
        ...(tunnelLabel(draft) !== null ? (['tunnel'] as const) : []),
        'tcp',
        'tls',
        ...(mintsToken(draft) ? (['token'] as const) : []),
        'auth',
        ...(draft.startupSql?.trim() ? (['startup'] as const) : []),
        'ready',
      ];
      for (const step of later) steps.push({ step, status: 'skipped', durationMs: 0 });
      return { ok: false, steps, serverVersion: null };
    }
  }
  for (const [hop] of hops.entries()) ok &&= await run('sshHop', null, hop);
  // WP 4.1 for 5.19: the mock pretends a cloud tunnel opened and a sign-in token arrived; the core refuses both.
  const tunnel = tunnelLabel(draft);
  if (ok && tunnel !== null) ok &&= await run('tunnel', null, undefined, tunnel);
  // The core's test reports a driver's refusal at `ready`, and the steps before it as passed (startup never ran).
  const plaintext = plaintextRefusal(draft);
  if (plaintext) {
    steps.push(
      { step: 'tcp', status: 'ok', durationMs: 0 },
      { step: 'tls', status: 'skipped', durationMs: 0 },
      { step: 'auth', status: 'ok', durationMs: 0 },
    );
    if (draft.startupSql?.trim()) steps.push({ step: 'startup', status: 'skipped', durationMs: 0 });
    steps.push({
      step: 'ready',
      status: 'error',
      durationMs: 0,
      message: plaintext.message,
      error: plaintext,
    });
    return { ok: false, steps, serverVersion: null };
  }
  const tls = draft.ssl.mode !== 'disable' && engine !== 'sqlite';
  let password: 'ok' | 'withheld' = 'ok';
  if (ok)
    try {
      password = await testPassword(mock, draft, origin, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      // The core asks before it connects, and reports a failure there at `ready`, the steps before it as passed.
      const cancelled = toSuiteError(error);
      steps.push(
        { step: 'tcp', status: 'ok', durationMs: 0 },
        { step: 'tls', status: tls ? 'ok' : 'skipped', durationMs: 0 },
        { step: 'auth', status: 'ok', durationMs: 0 },
      );
      if (draft.startupSql?.trim()) steps.push({ step: 'startup', status: 'skipped', durationMs: 0 });
      steps.push({
        step: 'ready',
        status: 'error',
        durationMs: 0,
        message: cancelled.message,
        error: cancelled,
      });
      return { ok: false, steps, serverVersion: null };
    }
  ok &&= await run('tcp', refused);
  if (ok && tls) ok &&= await run('tls', null);
  else steps.push({ step: 'tls', status: 'skipped', durationMs: 0 });
  if (ok && draft.auth && mintsToken(draft)) ok &&= await run('token', null, undefined, draft.auth.kind);
  const signInRefused: SuiteError | null =
    password === 'withheld'
      ? {
          code: 'AUTH_FAILED',
          message: `password authentication failed for user "${draft.user ?? 'user'}"`,
          retryable: false,
        }
      : null;
  if (ok) ok &&= await run('auth', failure ?? signInRefused);
  const sql = draft.startupSql ?? '';
  if (ok && sql.trim() !== '') {
    const count = startupStatements(sql, sqlDialect(engine)).length;
    ok &&= await run(
      'startup',
      startupRefusal(sql, sqlDialect(engine)),
      undefined,
      `${count} ${count === 1 ? 'statement' : 'statements'}`,
    );
  }
  if (ok) ok &&= await run('ready', null);
  return { ok, steps, serverVersion: ok ? serverVersion(draft.engine).version : null };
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
  // Every session the mock opens runs the startup SQL first (§7.1).
  if (change.open === true && !state.open) logStartup(mock, state.connectionId, state.sessionKey);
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
