import type { IntrospectOptions } from '@suite/driver-api';
import { JSON_RPC_CODES, type ProtocolMethod } from '@suite/driver-api/protocol';

import {
  engineFor,
  ProtocolError,
  sessionFor,
  type Call,
  type Handler,
  type OpenSession,
  type ServerContext,
} from './context';

// Introspection, administration and the dialect's builders over the protocol (WP 5.1 §3.3.2,
// docs/protocols/external-driver.md §5.3, §5.4). Each method's params name the arguments of the Introspector,
// DriverDescriptor or Dialect method of the same name; they are passed in that method's order. Every catalog
// statement a call reports goes to the host as `introspect.statement`, tagged with the call's id, before its answer.

const missing = (method: string): ProtocolError =>
  new ProtocolError(JSON_RPC_CODES.methodNotFound, `This driver has no ${method}`);

/** The options every catalog call passes last: catalog statements reported to the host under this call's id. */
const optionsFor = (ctx: ServerContext, call: Call): Required<IntrospectOptions> => ({
  onStatement: (statement) =>
    ctx.notify('introspect.statement', {
      requestId: call.id,
      statement: {
        sql: statement.sql,
        startedAt: statement.startedAt,
        durationMs: statement.durationMs,
        status: statement.status,
        rowCount: statement.rowCount,
        error: statement.error,
      },
    }),
});

type Catalog = {
  [M in Extract<ProtocolMethod, `introspect.${string}` | `admin.${string}`>]: Handler<M>;
};

/** A catalog handler: finds the session, then runs `fn` on it with the call's options. */
const on = <M extends keyof Catalog>(
  fn: (
    open: OpenSession,
    params: Parameters<Catalog[M]>[1],
    opts: Required<IntrospectOptions>,
  ) => ReturnType<Catalog[M]>,
): Catalog[M] =>
  ((ctx: ServerContext, params: Parameters<Catalog[M]>[1], call: Call) =>
    fn(sessionFor(ctx, params.sessionId), params, optionsFor(ctx, call))) as Catalog[M];

export const catalogHandlers: Catalog = {
  'introspect.databases': on<'introspect.databases'>(({ session }, _p, opts) =>
    session.introspector.databases(opts),
  ),
  'introspect.schemas': on<'introspect.schemas'>(({ session }, p, opts) =>
    session.introspector.schemas(p.database, opts),
  ),
  'introspect.objects': on<'introspect.objects'>(({ session }, p, opts) =>
    session.introspector.objects(p.scope, p.kinds, opts),
  ),
  'introspect.table': on<'introspect.table'>(({ session }, p, opts) =>
    session.introspector.table(p.ref, opts),
  ),
  'introspect.tables': on<'introspect.tables'>(async ({ session, engine }, p, opts) => {
    // Only where the handshake said `bulkTables`: the host never calls it otherwise.
    if (engine.bulkTables !== true || !session.introspector.tables) throw missing('introspect.tables');
    return session.introspector.tables(p.scope, opts);
  }),
  'introspect.ddl': on<'introspect.ddl'>(({ session }, p, opts) => session.introspector.ddl(p.ref, opts)),
  'introspect.completion': on<'introspect.completion'>(({ session }, p, opts) =>
    session.introspector.completion(p.scope, opts),
  ),
  'introspect.types': on<'introspect.types'>(({ session }, p, opts) =>
    session.introspector.types(p.database, opts),
  ),
  'introspect.estimateCount': on<'introspect.estimateCount'>(({ session }, p, opts) =>
    session.introspector.estimateCount(p.ref, opts),
  ),
  'admin.explainPlan': on<'admin.explainPlan'>(async ({ session, engine, controller }, p, opts) => {
    const { descriptor } = engine;
    if (!descriptor.explainPlan) throw missing('admin.explainPlan');
    return descriptor.explainPlan(session, p.sql, { ...opts, analyze: p.analyze, signal: controller.signal });
  }),
  'admin.processList': on<'admin.processList'>(async ({ session, engine: { descriptor } }, _p, opts) => {
    if (!descriptor.processList) throw missing('admin.processList');
    return descriptor.processList(session, opts);
  }),
  'admin.locks': on<'admin.locks'>(async ({ session, engine: { descriptor } }, _p, opts) => {
    if (!descriptor.locks) throw missing('admin.locks');
    return descriptor.locks(session, opts);
  }),
  'admin.serverStatus': on<'admin.serverStatus'>(async ({ session, engine: { descriptor } }, _p, opts) => {
    if (!descriptor.serverStatus) throw missing('admin.serverStatus');
    return descriptor.serverStatus(session, opts);
  }),
  'admin.serverVariables': on<'admin.serverVariables'>(
    async ({ session, engine: { descriptor } }, p, opts) => {
      if (!descriptor.serverVariables) throw missing('admin.serverVariables');
      return descriptor.serverVariables(session, p.kind, opts);
    },
  ),
  'admin.principals': on<'admin.principals'>(async ({ session, engine: { descriptor } }, _p, opts) => {
    if (!descriptor.principals) throw missing('admin.principals');
    return descriptor.principals(session, opts);
  }),
  'admin.currentAccount': on<'admin.currentAccount'>(
    async ({ session, engine: { descriptor } }, _p, opts) => {
      if (!descriptor.currentAccount) throw missing('admin.currentAccount');
      return descriptor.currentAccount(session, opts);
    },
  ),
  'admin.privileges': on<'admin.privileges'>(async ({ session, engine: { descriptor } }, p, opts) => {
    if (!descriptor.privileges) throw missing('admin.privileges');
    return descriptor.privileges(session, p.scope, opts);
  }),
};

type Builders = {
  [M in Extract<ProtocolMethod, `dialect.${string}`>]: Handler<M>;
};

/** The dialect's builders, run by the engine the host names for the server it names. */
export const dialectHandlers: Builders = {
  'dialect.select': async (ctx, { engine, server, query }) => ({
    sql: await engineFor(ctx, engine).descriptor.createDialect(server).select(query),
  }),
  'dialect.count': async (ctx, { engine, server, query }) => ({
    sql: await engineFor(ctx, engine).descriptor.createDialect(server).count(query),
  }),
  'dialect.rowChanges': async (ctx, { engine, server, input }) => ({
    statements: await engineFor(ctx, engine).descriptor.createDialect(server).rowChanges(input),
  }),
  'dialect.structure': async (ctx, { engine, server, op, current }) => {
    const built = await engineFor(ctx, engine).descriptor.createDialect(server).structure(op, current);
    return { statements: built.statements, warnings: built.warnings, transactional: built.transactional };
  },
};
