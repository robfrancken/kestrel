import {
  suiteError,
  type DbPrincipal,
  type ExplainNode,
  type ExplainPlan,
  type ObjectRef,
  type PrivilegeGrant,
  type ServerProcess,
} from '@suite/contracts';

import type { DriverDescriptor, DriverSession } from '../types';
import { createFakeDialect } from './dialect';
import { attempt } from './introspector';
import { readOp, type FakeRef } from './ops';
import { parsePlain } from './plain';
import type { FakeServer, FakeSessionHandle } from './server';
import { findTable, rowsOf } from './tables';

// The FakeDriver's optional methods (WP 4.1): plans, server activity and principals, over the fake server's own
// state. Every one reports one statement, `SELECT fake_introspect('<method>')`, as the introspector does.

export type FakeAdmin = Required<
  Pick<
    DriverDescriptor,
    | 'explainPlan'
    | 'explainRunning'
    | 'processList'
    | 'locks'
    | 'killProcess'
    | 'serverStatus'
    | 'serverVariables'
    | 'principals'
    | 'privileges'
  >
>;

const MAX_CONNECTIONS = 100;

function handleOf(server: FakeServer, session: DriverSession): FakeSessionHandle {
  const handle = session.backendId === null ? undefined : server.session(session.backendId);
  if (!handle) throw suiteError('CONNECTION_LOST', 'connection to server was lost', { retryable: true });
  return handle;
}

/** The plan the fake would run `sql` with: one node per step, row estimates from the tables' current rows. */
function planOf(server: FakeServer, database: string | null, sql: string): ExplainNode {
  let next = 0;
  const node = (type: string, rows: number, extra: Partial<ExplainNode> = {}): ExplainNode => ({
    id: `n${++next}`,
    type,
    relation: null,
    detail: null,
    estimatedRows: rows,
    actualRows: null,
    loops: null,
    startupCost: 0,
    totalCost: Math.round(rows * 1.1 + 1) / 100,
    actualTimeMs: null,
    buffers: null,
    spilled: null,
    extra: {},
    children: [],
    ...extra,
  });
  const scan = (ref: FakeRef): ExplainNode => {
    const db = server.database(database);
    const table = findTable(db, ref);
    const relation: ObjectRef = {
      connectionId: '',
      database,
      schema: ref.schema,
      name: ref.name,
      kind: table.kind,
    };
    return node('Seq Scan', rowsOf(db, table).rows.length, { relation });
  };
  const op = /^\s*EXPLAIN\s/i.test(sql) ? null : readOp(sql);
  if (op === null) {
    const plain = parsePlain(sql);
    if (plain.kind === 'literals' || plain.kind === 'sleep' || plain.kind === 'notice')
      return node('Result', 1);
    throw suiteError('QUERY_ERROR', 'EXPLAIN is not available for this statement', { engineCode: '42601' });
  }
  switch (op.op) {
    case 'select': {
      const child = scan(op.ref);
      return node('Limit', Math.min(op.limit, child.estimatedRows ?? 0), { children: [child] });
    }
    case 'count':
      return node('Aggregate', 1, { children: [scan(op.ref)] });
    case 'insert': {
      const { relation } = scan(op.ref);
      return node('Insert', 0, { relation, children: [node('Result', 1)] });
    }
    case 'update':
    case 'delete': {
      const child = scan(op.ref);
      child.detail = `Filter: ${Object.keys(op.key).join(', ')}`;
      return node(op.op === 'update' ? 'Update' : 'Delete', 0, {
        relation: child.relation,
        children: [child],
      });
    }
    default:
      throw suiteError('QUERY_ERROR', `EXPLAIN is not available for ${op.op}`, { engineCode: '42601' });
  }
}

const planFrom = (
  engine: string,
  root: ExplainNode,
  analyzed: boolean,
  executionMs: number | null,
): ExplainPlan => ({
  engine,
  analyzed,
  root,
  planningMs: 0.01,
  executionMs,
  raw: { format: 'json', text: JSON.stringify([{ Plan: root }]) },
  highlights: [],
  truncated: false,
});

const stateOf = (handle: FakeSessionHandle, caller: string): ServerProcess['state'] => {
  if (handle.backendId === caller || handle.statement() !== null) return 'active';
  return handle.transactionState() === 'idle' ? 'idle' : 'idleInTransaction';
};

/** The FakeDriver's optional descriptor methods over `server`. */
export function createFakeAdmin(server: FakeServer, engine: string): FakeAdmin {
  const dialect = createFakeDialect(engine);
  return {
    explainPlan: (session, sql, opts) =>
      attempt('explainPlan', opts, async () => {
        const handle = handleOf(server, session);
        const root = planOf(server, handle.database, sql);
        if (!opts.analyze) return planFrom(engine, root, false, null);
        // EXPLAIN ANALYZE runs the statement; the core has already gated it.
        const started = performance.now();
        let returned = 0;
        const result = await session.execute(sql, {
          signal: opts.signal,
          batchSize: 1000,
          onColumns: () => undefined,
          onRows: (rows) => {
            returned += rows.length;
            return Promise.resolve();
          },
        });
        const ms = Math.round((performance.now() - started) * 1000) / 1000;
        root.actualRows = result.returnedRows ? returned : (result.rowsAffected ?? 0);
        root.loops = 1;
        root.actualTimeMs = ms;
        return planFrom(engine, root, true, ms);
      }),
    explainRunning: (session, processId, opts) =>
      attempt('explainRunning', opts, () => {
        handleOf(server, session);
        const target = server.session(processId);
        if (!target)
          throw suiteError('QUERY_ERROR', `process ${processId} does not exist`, { engineCode: '42704' });
        const running = target.statement();
        if (!running)
          throw suiteError('QUERY_ERROR', `process ${processId} is not running a statement`, {
            engineCode: '55000',
          });
        return planFrom(engine, planOf(server, target.database, running.sql), false, null);
      }),
    processList: (session, opts) =>
      attempt('processList', opts, () => {
        const caller = handleOf(server, session).backendId;
        const now = Date.now();
        return server.listSessions().map((handle): ServerProcess => {
          const running = handle.statement();
          return {
            id: handle.backendId,
            user: handle.user,
            database: handle.database,
            clientAddress: null,
            applicationName: handle.applicationName,
            state: stateOf(handle, caller),
            query:
              running?.sql ?? (handle.backendId === caller ? "SELECT fake_introspect('processList')" : null),
            backendStartedAt: handle.startedAt,
            queryStartedAt: running ? new Date(running.startedAt).toISOString() : null,
            durationMs: running ? now - running.startedAt : null,
            wait: null,
            blockedBy: [],
            background: false,
            own: handle.backendId === caller,
          };
        });
      }),
    locks: (session, opts) =>
      attempt('locks', opts, () => {
        handleOf(server, session);
        // Each open transaction holds its own transaction id lock, as in Postgres.
        return server
          .listSessions()
          .filter((handle) => handle.transactionState() !== 'idle')
          .map((handle) => ({
            processId: handle.backendId,
            lockType: 'virtualxid',
            mode: 'ExclusiveLock',
            granted: true,
            relation: null,
          }));
      }),
    async killProcess(target, connectAux) {
      const aux = await connectAux();
      try {
        const fn = target.mode === 'query' ? 'fake_cancel' : 'fake_terminate';
        await aux.execute(`SELECT ${fn}(${dialect.literal(target.processId)})`, {
          signal: new AbortController().signal,
          batchSize: 1,
          onColumns: () => undefined,
          onRows: () => Promise.resolve(),
        });
      } finally {
        await aux.close();
      }
    },
    serverStatus: (session, opts) =>
      attempt('serverStatus', opts, () => {
        handleOf(server, session);
        return {
          version: server.options.version,
          uptimeSeconds: Math.floor((Date.now() - server.startedAt) / 1000),
          connections: { current: server.openSessions(), max: MAX_CONNECTIONS },
          replica: null,
          ssl: false,
          features: [],
        };
      }),
    serverVariables: (session, kind, opts) =>
      attempt('serverVariables', opts, () => {
        handleOf(server, session);
        const variable = (name: string, value: string, description: string) => ({
          name,
          value,
          source: kind === 'variables' ? 'default' : null,
          pendingRestart: kind === 'variables' ? false : null,
          description,
        });
        return kind === 'variables'
          ? [
              variable('server_version', server.options.version, 'The server version'),
              variable('max_connections', String(MAX_CONNECTIONS), 'The most sessions at once'),
              variable('statement_timeout', '0', 'Statement timeout in milliseconds; 0 turns it off'),
            ]
          : [
              variable('sessions', String(server.openSessions()), 'Open sessions'),
              variable(
                'uptime',
                String(Math.floor((Date.now() - server.startedAt) / 1000)),
                'Seconds since start',
              ),
            ];
      }),
    principals: (session, opts) =>
      attempt('principals', opts, () => {
        handleOf(server, session);
        return [...server.principals.values()]
          .map((principal): DbPrincipal => ({
            name: principal.name,
            host: null,
            kind: principal.kind,
            canLogin: principal.canLogin,
            attributes: { ...principal.attributes },
            memberOf: structuredClone(principal.memberOf),
            passwordExpiresAt: null,
            locked: null,
          }))
          .sort((a, b) => a.name.localeCompare(b.name));
      }),
    privileges: (session, scope, opts) =>
      attempt('privileges', opts, () => {
        handleOf(server, session);
        const on = (grant: PrivilegeGrant, ref: ObjectRef): boolean =>
          grant.object.kind === 'object' &&
          grant.object.ref.schema === ref.schema &&
          grant.object.ref.name === ref.name;
        return structuredClone(
          server.grants.filter(
            (grant) =>
              (scope.principal === undefined || grant.principal === scope.principal) &&
              (scope.object === undefined || on(grant, scope.object)),
          ),
        );
      }),
  };
}
