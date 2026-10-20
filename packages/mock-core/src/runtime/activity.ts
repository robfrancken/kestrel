import { suiteError, type KillMode, type ServerProcess, type ServerStatus } from '@suite/contracts';

import { KILL_PRIVILEGE, OTHER_PROCESSES, SUPERUSER, type ServerEngine } from '../fixtures/admin';
import { asMockEngine, SERVER_VERSIONS } from '../fixtures/engines';
import type { OpenConnection } from './connections';
import type { MockState } from './state';

// activity.* (WP 4.1 for WP 5.10): the connection's own sessions and the fixture's other clients. A kill changes what
// the next list shows; nothing else about the mock server changes.

/** Per connection: the other clients' sessions as kills left them. */
const sessions = new WeakMap<MockState, Map<string, ServerProcess[]>>();

/** The connection's server engine; UNSUPPORTED for SQLite, which has no server sessions or accounts. */
export function serverEngine(open: OpenConnection): ServerEngine {
  const engine = asMockEngine(open.server.engine);
  if (engine === 'sqlite') throw suiteError('UNSUPPORTED', 'SQLite has no server sessions or accounts.');
  return engine;
}

function others(mock: MockState, connectionId: string): ServerProcess[] {
  let byConnection = sessions.get(mock);
  if (!byConnection) sessions.set(mock, (byConnection = new Map<string, ServerProcess[]>()));
  let list = byConnection.get(connectionId);
  if (!list) {
    const now = mock.now().getTime();
    const at = (secondsAgo: number) => new Date(now - secondsAgo * 1000).toISOString();
    list = OTHER_PROCESSES.map(({ startedSecondsAgo, ...process }) => ({
      ...process,
      backendStartedAt: at(startedSecondsAgo + 30),
      queryStartedAt: process.query === null ? null : at(startedSecondsAgo),
      durationMs: process.state === 'active' || process.state === 'waiting' ? startedSecondsAgo * 1000 : null,
      own: false,
    }));
    byConnection.set(connectionId, list);
  }
  return list;
}

/** The connection's own sessions (one per session key), then the other clients'. */
export function processList(mock: MockState, open: OpenConnection, includeIdle: boolean): ServerProcess[] {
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
    backendStartedAt: started,
    queryStartedAt: null,
    durationMs: null,
    wait: null,
    blockedBy: [],
    background: false,
    own: true,
  }));
  return [...own, ...others(mock, open.connectionId)].filter(
    (process) => includeIdle || process.state !== 'idle',
  );
}

/** The statement a kill runs, for the gate and the console log. */
export function killSql(engine: ServerEngine, processId: string, mode: KillMode): string {
  const id = Number.parseInt(processId, 10);
  if (engine === 'postgres') return `SELECT pg_${mode === 'query' ? 'cancel' : 'terminate'}_backend(${id})`;
  return `KILL ${mode === 'query' ? 'QUERY' : 'CONNECTION'} ${id}`;
}

/** Ends a query or a session. NOT_FOUND for no such session; QUERY_ERROR for a superuser's without the privilege. */
export function kill(mock: MockState, open: OpenConnection, processId: string, mode: KillMode): void {
  const engine = serverEngine(open);
  const list = others(mock, open.connectionId);
  const target = list.find((process) => process.id === processId);
  if (!target) {
    if (processList(mock, open, true).some((process) => process.id === processId)) return;
    throw suiteError('NOT_FOUND', `No session ${processId} on this server`);
  }
  if (target.background || target.user === SUPERUSER[engine])
    throw suiteError('QUERY_ERROR', 'Permission denied to end that session', {
      data: { missingPrivilege: KILL_PRIVILEGE[engine] },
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
    connections: { current: processList(mock, open, true).length, max: engine === 'postgres' ? 100 : 151 },
    replica: config.environment === 'production' ? { role: 'primary', lagSeconds: null } : null,
    ssl: config.ssl.mode !== 'disable',
    features: engine === 'postgres' ? ['pg_stat_statements'] : ['performance_schema'],
  };
}
