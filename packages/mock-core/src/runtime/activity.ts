import {
  KILL_QUERY_PREVIEW_MAX,
  PROCESS_QUERY_MAX_BYTES,
  PROCESSES_MAX,
  suiteError,
  type BoundedList,
  type KillMode,
  type KillTarget,
  type ServerProcess,
  type ServerStatus,
  type StatementSummary,
} from '@suite/contracts';

import {
  KILL_PRIVILEGE,
  LIMITED_ACCOUNT,
  OTHER_PROCESSES,
  SUPERUSER,
  type ServerEngine,
} from '../fixtures/admin';
import { asMockEngine, literal, SERVER_VERSIONS } from '../fixtures/engines';
import type { OpenConnection } from './connections';
import { summarize } from './safety';
import type { MockState } from './state';

// activity.* (WP 4.1 for WP 5.10): the connection's own sessions and the fixture's other clients. A kill changes what
// the next list shows; nothing else about the mock server changes.

/** Per connection: the other clients' sessions as kills left them. */
const sessions = new WeakMap<MockState, Map<string, ServerProcess[]>>();

/** Per connection: the ids activity.list returned, which are all a kill may name (WP 5.10 plan §2.5). */
const listed = new WeakMap<MockState, Map<string, Set<string>>>();

/** The connection's server engine; UNSUPPORTED for SQLite, which has no server sessions or accounts. */
export function serverEngine(open: OpenConnection): ServerEngine {
  const engine = asMockEngine(open.server.engine);
  if (engine === 'sqlite') throw suiteError('UNSUPPORTED', 'SQLite has no server sessions or accounts.');
  return engine;
}

/** Text cut to `maxBytes` of UTF-8, whole characters only. */
function cut(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= maxBytes) return { text, truncated: false };
  const decoded = new TextDecoder().decode(bytes.slice(0, maxBytes));
  return { text: decoded.endsWith('�') ? decoded.slice(0, -1) : decoded, truncated: true };
}

function others(mock: MockState, connectionId: string): ServerProcess[] {
  let byConnection = sessions.get(mock);
  if (!byConnection) sessions.set(mock, (byConnection = new Map<string, ServerProcess[]>()));
  let list = byConnection.get(connectionId);
  if (!list) {
    const now = mock.now().getTime();
    const at = (secondsAgo: number) => new Date(now - secondsAgo * 1000).toISOString();
    list = OTHER_PROCESSES.map(({ startedSecondsAgo, query, ...process }) => {
      const text = query === null ? null : cut(query, PROCESS_QUERY_MAX_BYTES);
      return {
        ...process,
        query: text?.text ?? null,
        queryTruncated: text?.truncated ?? false,
        backendStartedAt: at(startedSecondsAgo + 30),
        queryStartedAt: query === null ? null : at(startedSecondsAgo),
        // The time in the current state, as the drivers report it: an open transaction's idle time counts too.
        durationMs:
          process.state === 'active' || process.state === 'waiting' || process.state === 'idleInTransaction'
            ? startedSecondsAgo * 1000
            : null,
        own: false,
      };
    });
    byConnection.set(connectionId, list);
  }
  return list;
}

/** The privilege the connection's account lacks to see every session (WP 5.10 K1), or null. */
function limitedBy(mock: MockState, open: OpenConnection): string | null {
  const limited = LIMITED_ACCOUNT[serverEngine(open)];
  return limited !== null && mock.connection(open.connectionId).user === limited.user
    ? limited.privilege
    : null;
}

/**
 * The connection's own sessions (one per session key), then the other clients', at most PROCESSES_MAX. An account
 * without the privilege to see other accounts' sessions sees only its own.
 */
export function processList(
  mock: MockState,
  open: OpenConnection,
  includeIdle: boolean,
): BoundedList<ServerProcess> {
  serverEngine(open);
  const config = mock.connection(open.connectionId);
  const started = mock.iso();
  // An open connection holds its browse session even before anything ran in it.
  const keys = new Set(['browse', ...open.sessions.keys()]);
  const own = [...keys].map((key, index): ServerProcess => ({
    id: String(5000 + index),
    user: config.user,
    database: config.database,
    clientAddress: '127.0.0.1',
    applicationName: key,
    state: 'idle',
    query: null,
    queryTruncated: false,
    backendStartedAt: started,
    queryStartedAt: null,
    durationMs: null,
    wait: null,
    blockedBy: [],
    background: false,
    own: true,
  }));
  const limited = limitedBy(mock, open) !== null;
  const visible = others(mock, open.connectionId).filter(
    (process) => !limited || process.user === config.user,
  );
  const all = [...own, ...visible].filter((process) => includeIdle || process.state !== 'idle');
  return { items: all.slice(0, PROCESSES_MAX), truncated: all.length > PROCESSES_MAX };
}

/** Records the ids an activity.list answer returned. */
export function rememberListed(mock: MockState, connectionId: string, items: readonly ServerProcess[]): void {
  let byConnection = listed.get(mock);
  if (!byConnection) listed.set(mock, (byConnection = new Map<string, Set<string>>()));
  const ids = byConnection.get(connectionId) ?? new Set<string>();
  for (const item of items) ids.add(item.id);
  byConnection.set(connectionId, ids);
}

/**
 * The session a kill names, refused as the core refuses it: an id the connection never listed (`notListed`), a session
 * that has ended (`processGone`), or one of the connection's own (`ownSession`).
 */
export function killTarget(mock: MockState, open: OpenConnection, processId: string): KillTarget {
  if (!listed.get(mock)?.get(open.connectionId)?.has(processId))
    throw suiteError('INVALID_INPUT', 'That session is not in the list this connection showed.', {
      data: { reason: 'notListed' },
    });
  const process = processList(mock, open, true).items.find((p) => p.id === processId);
  if (!process)
    throw suiteError('NOT_FOUND', 'That session has already ended.', { data: { reason: 'processGone' } });
  if (process.own)
    throw suiteError('INVALID_INPUT', 'This is one of the sessions this connection uses itself.', {
      data: { reason: 'ownSession' },
    });
  return {
    id: process.id,
    user: process.user,
    database: process.database,
    query: process.query === null ? null : process.query.slice(0, KILL_QUERY_PREVIEW_MAX),
    queryTruncated: process.queryTruncated || (process.query?.length ?? 0) > KILL_QUERY_PREVIEW_MAX,
  };
}

/** What the engine's `Dialect.kill` builds: the process id through literal(), never raw. */
export function killSql(engine: ServerEngine, processId: string, mode: KillMode): string {
  const id = literal(engine, /^\d+$/.test(processId) ? Number(processId) : processId);
  if (engine === 'postgres') return `SELECT pg_${mode === 'query' ? 'cancel' : 'terminate'}_backend(${id})`;
  return `KILL ${mode === 'query' ? 'QUERY' : 'CONNECTION'} ${id}`;
}

/** The kill statement as the core classifies it: a cancel is a write, ending a session destructive data loss. */
export function killStatements(engine: ServerEngine, sql: string, mode: KillMode): StatementSummary[] {
  const destructive = mode === 'connection';
  return summarize(sql, engine).map((statement) => ({
    ...statement,
    classification: {
      ...statement.classification,
      kind: 'write',
      destructive,
      reasons: destructive ? ['dataLoss'] : [],
    },
  }));
}

/** Ends a query or a session. QUERY_ERROR with reason missingPrivilege for a superuser's or a server worker's. */
export function kill(mock: MockState, open: OpenConnection, processId: string, mode: KillMode): void {
  const engine = serverEngine(open);
  const list = others(mock, open.connectionId);
  const target = list.find((process) => process.id === processId);
  if (!target) return; // one of the connection's own sessions: the mock keeps it
  if (target.background || target.user === SUPERUSER[engine])
    throw suiteError('QUERY_ERROR', 'Permission denied to end that session', {
      data: { reason: 'missingPrivilege', privilege: KILL_PRIVILEGE[engine] },
    });
  if (mode === 'connection') {
    list.splice(list.indexOf(target), 1);
    for (const process of list) process.blockedBy = process.blockedBy.filter((id) => id !== processId);
  } else if (target.state === 'active' || target.state === 'waiting') {
    Object.assign(target, { state: 'idle', durationMs: null, wait: null, blockedBy: [] });
  }
}

export function serverStatus(mock: MockState, open: OpenConnection): ServerStatus {
  const engine = serverEngine(open);
  const config = mock.connection(open.connectionId);
  return {
    version: SERVER_VERSIONS[engine].version,
    uptimeSeconds: 12 * 86_400,
    connections: {
      current: processList(mock, open, true).items.length,
      max: engine === 'postgres' ? 100 : 151,
    },
    replica: config.environment === 'production' ? { role: 'primary', lagSeconds: null } : null,
    ssl: config.ssl.mode !== 'disable',
    features: engine === 'postgres' ? ['pg_stat_statements'] : ['performance_schema'],
    limitedBy: limitedBy(mock, open),
  };
}
