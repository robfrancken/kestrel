import {
  PASSWORD_MASK,
  PROCESS_QUERY_MAX_BYTES,
  type DbPrincipal,
  type DriverFeature,
  type ExplainPlan,
  type KillMode,
  type SecurityOperation,
} from '@suite/contracts';
import { expect, it, type TestContext } from 'vitest';

import type { DriverDescriptor, DriverSession } from '../types';
import { run, toNumber, type SuiteContext } from './context';

// Groups for the optional driver methods of WP 4.1 (plans, server activity, principals). A driver declares what it
// has in `capabilities.features`; each test skips as not supported when its feature isn't declared.

/**
 * Which method (or dialect builder) each feature promises. `explainAnalyze` is an option of `explainPlan`;
 * `killProcess` is `dialect.kill`, whose statement the core gates and runs. `principals` brings `currentAccount`, and
 * `securityDdl` the `capabilities.security` descriptor the UI and the core read (WP 5.11, K2 and K3).
 */
const FEATURE_METHODS: Record<DriverFeature, (ctx: SuiteContext) => boolean> = {
  explainPlan: (ctx) => ctx.fixture.descriptor.explainPlan !== undefined,
  explainAnalyze: (ctx) => ctx.fixture.descriptor.explainPlan !== undefined,
  processList: (ctx) => ctx.fixture.descriptor.processList !== undefined,
  locks: (ctx) => ctx.fixture.descriptor.locks !== undefined,
  killProcess: (ctx) => ctx.dialect.kill !== undefined,
  serverStatus: (ctx) => ctx.fixture.descriptor.serverStatus !== undefined,
  serverVariables: (ctx) => ctx.fixture.descriptor.serverVariables !== undefined,
  principals: (ctx) =>
    ctx.fixture.descriptor.principals !== undefined && ctx.fixture.descriptor.currentAccount !== undefined,
  privileges: (ctx) => ctx.fixture.descriptor.privileges !== undefined,
  securityDdl: (ctx) => ctx.dialect.security !== undefined && ctx.capabilities.security !== undefined,
};

/** The feature a present method must be declared under. */
const METHOD_FEATURES = [
  ['explainPlan', 'explainPlan'],
  ['processList', 'processList'],
  ['locks', 'locks'],
  ['serverStatus', 'serverStatus'],
  ['serverVariables', 'serverVariables'],
  ['principals', 'principals'],
  ['currentAccount', 'principals'],
  ['privileges', 'privileges'],
] as const satisfies readonly (readonly [keyof DriverDescriptor, DriverFeature])[];

const declared = (ctx: SuiteContext, feature: DriverFeature): boolean =>
  ctx.capabilities.features?.includes(feature) ?? false;

/** Skips the running test unless the driver declares every one of `features`. */
function need(ctx: SuiteContext, test: TestContext, ...features: DriverFeature[]): void {
  const missing = features.filter((feature) => !declared(ctx, feature));
  if (missing.length > 0) test.skip(`not supported: ${missing.join(', ')}`);
}

type OptionalMethod = (typeof METHOD_FEATURES)[number][0];

/**
 * The descriptor, for a test whose features `need` has checked. A declared feature without its method fails the
 * call here and the `features` group.
 */
const optional = (ctx: SuiteContext): Required<Pick<DriverDescriptor, OptionalMethod>> =>
  ctx.fixture.descriptor as Required<Pick<DriverDescriptor, OptionalMethod>>;

/**
 * Kills a session as the core does: the dialect's statement, run on a short-lived extra session (the core gates it
 * first, under the `admin` safety origin).
 */
async function kill(ctx: SuiteContext, processId: string, mode: KillMode): Promise<void> {
  const sql = ctx.dialect.kill?.({ processId, mode });
  if (sql === undefined) throw new Error('The driver declares killProcess without dialect.kill');
  const aux = await ctx.connect();
  try {
    await run(aux, sql);
  } finally {
    await aux.close();
  }
}

/** Attribute keys and values that would be a password or its hash (`rolpassword`, `authentication_string`, …). */
const SECRET_KEY = /pass|authentication_string|hash|verifier/i;
const SECRET_VALUE = /^(?:md5[0-9a-f]{32}|SCRAM-SHA-256\$|\*[0-9A-F]{40}$|\$A\$)/;

/** The attributes of a principal that look like a password or its hash. */
const secretAttributes = (principal: DbPrincipal): string[] =>
  Object.entries(principal.attributes).flatMap(([key, value]) =>
    SECRET_KEY.test(key) || (typeof value === 'string' && SECRET_VALUE.test(value)) ? [key] : [],
  );

/** The statements of one security operation, for a test whose `securityDdl` feature `need` has checked. */
function securityDdl(ctx: SuiteContext, op: SecurityOperation): { sql: string; display: string }[] {
  const built = ctx.dialect.security?.(op);
  if (!built) throw new Error('The driver declares securityDdl without dialect.security');
  return built.statements;
}

const signal = (): AbortSignal => new AbortController().signal;
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function rowCount(ctx: SuiteContext, name: string): Promise<number> {
  const result = await run(ctx.session, await ctx.dialect.count({ ref: ctx.ref(name), filters: null }));
  return toNumber(result.rows[0]?.[0]);
}

const expectPlan = (plan: ExplainPlan, analyzed: boolean): void => {
  expect(plan.root.type).toMatch(/\S/);
  expect(plan.analyzed).toBe(analyzed);
  expect(plan.highlights).toEqual([]);
};

/** Retries `attempt` until it resolves, for state another session reaches asynchronously. */
async function eventually<T>(attempt: () => Promise<T>, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await attempt();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await pause(100);
    }
  }
}

/**
 * Waits until the session with `id` is running a statement: until the process list shows it active, or for a moment
 * when the driver has no process list.
 */
async function untilRunning(ctx: SuiteContext, id: string): Promise<void> {
  if (!declared(ctx, 'processList')) return pause(500);
  await eventually(async () => {
    const found = (await optional(ctx).processList(ctx.session)).find((process) => process.id === id);
    if (found?.state !== 'active') throw new Error(`Session ${id} isn't running a statement yet`);
  });
}

/** Waits until `session` can no longer run a statement: the server has closed it. */
async function eventuallyDead(ctx: SuiteContext, session: DriverSession): Promise<void> {
  const sql = await ctx.dialect.count({ ref: ctx.ref('suite_customers'), filters: null });
  await eventually(async () => {
    const outcome = await run(session, sql).then(
      () => 'alive',
      () => 'dead',
    );
    if (outcome === 'alive') throw new Error('The killed session still runs statements');
  });
}

export function featuresGroup(ctx: SuiteContext): void {
  it('has a method for every feature it declares', () => {
    for (const feature of ctx.capabilities.features ?? [])
      expect(FEATURE_METHODS[feature](ctx), `${feature} is declared`).toBe(true);
  });

  it('declares every optional method it has', () => {
    for (const [name, feature] of METHOD_FEATURES)
      if (ctx.fixture.descriptor[name] !== undefined)
        expect(declared(ctx, feature), `${name} exists`).toBe(true);
    if (ctx.dialect.security !== undefined)
      expect(declared(ctx, 'securityDdl'), 'dialect.security exists').toBe(true);
    if (ctx.capabilities.security !== undefined)
      expect(declared(ctx, 'securityDdl'), 'capabilities.security exists').toBe(true);
    if (ctx.dialect.kill !== undefined)
      expect(declared(ctx, 'killProcess'), 'dialect.kill exists').toBe(true);
    if (declared(ctx, 'explainAnalyze')) expect(declared(ctx, 'explainPlan')).toBe(true);
  });
}

export function explainPlanGroup(ctx: SuiteContext): void {
  it('plans a write without running it', async (test) => {
    need(ctx, test, 'explainPlan');
    const ref = ctx.ref('suite_customers');
    const structure = await ctx.session.introspector.table(ref);
    const [sql = ''] = await ctx.dialect.rowChanges({
      ref,
      structure,
      keyColumns: structure.primaryKey ?? [],
      changes: [{ op: 'insert', values: { email: 'suite-plan@example.com', name: 'Plan' } }],
      returning: false,
    });
    const before = await rowCount(ctx, 'suite_customers');
    const plan = await optional(ctx).explainPlan(ctx.session, sql, { analyze: false, signal: signal() });
    expectPlan(plan, false);
    expect(await rowCount(ctx, 'suite_customers')).toBe(before);
  });

  it('runs a read with ANALYZE when asked', async (test) => {
    need(ctx, test, 'explainPlan', 'explainAnalyze');
    const sql = await ctx.dialect.count({ ref: ctx.ref('suite_customers'), filters: null });
    expectPlan(await optional(ctx).explainPlan(ctx.session, sql, { analyze: true, signal: signal() }), true);
  });
}

export function activityGroup(ctx: SuiteContext): void {
  it('lists the calling session as its own', async (test) => {
    need(ctx, test, 'processList');
    if (ctx.session.backendId === null) return test.skip('not supported: the session has no backend id');
    const list = await optional(ctx).processList(ctx.session);
    const own = list.filter((process) => process.own);
    expect(own.map((process) => process.id)).toContain(ctx.session.backendId);
    for (const process of list) {
      expect(typeof process.queryTruncated, process.id).toBe('boolean');
      const bytes = new TextEncoder().encode(process.query ?? '').length;
      expect(bytes, process.id).toBeLessThanOrEqual(PROCESS_QUERY_MAX_BYTES);
    }
  });

  it('lists locks', async (test) => {
    need(ctx, test, 'locks');
    for (const lock of await optional(ctx).locks(ctx.session)) expect(lock.processId).toMatch(/\S/);
  });

  it('cancels only the query when asked', async (test) => {
    need(ctx, test, 'killProcess');
    const busy = await ctx.connect();
    if (busy.backendId === null) return test.skip('not supported: the session has no backend id');
    const id = busy.backendId;
    const running = run(busy, ctx.fixture.sleepSql(10)).catch((error: unknown) => error);
    await untilRunning(ctx, id);
    await kill(ctx, id, 'query');
    expect(await running).toMatchObject({ code: 'CANCELLED' });
    await run(busy, await ctx.dialect.count({ ref: ctx.ref('suite_customers'), filters: null }));
    expect(busy.isAlive()).toBe(true);
  });

  it('closes only the session it kills', async (test) => {
    need(ctx, test, 'killProcess');
    const victim = await ctx.connect();
    if (victim.backendId === null) return test.skip('not supported: the session has no backend id');
    await kill(ctx, victim.backendId, 'connection');
    await eventuallyDead(ctx, victim);
    expect(await rowCount(ctx, 'suite_customers')).toBeGreaterThan(0);
    expect(ctx.session.isAlive()).toBe(true);
  });

  it('reports server status', async (test) => {
    need(ctx, test, 'serverStatus');
    const status = await optional(ctx).serverStatus(ctx.session);
    expect(status.version).toMatch(/\S/);
    expect(status.connections.current).toBeGreaterThanOrEqual(1);
  });

  it('lists server variables and status counters', async (test) => {
    need(ctx, test, 'serverVariables');
    const variables = await optional(ctx).serverVariables(ctx.session, 'variables');
    expect(variables.length).toBeGreaterThan(0);
    for (const variable of variables) expect(variable.name).toMatch(/\S/);
    expect(Array.isArray(await optional(ctx).serverVariables(ctx.session, 'status'))).toBe(true);
  });
}

export function principalsGroup(ctx: SuiteContext): void {
  // Principals are server-wide, so the name is unique to the run (04 §2.4).
  const name = `suite_conf_${Math.random().toString(36).slice(2, 10)}`;
  const apply = async (statements: { sql: string }[]): Promise<void> => {
    for (const statement of statements) await run(ctx.session, statement.sql);
  };

  it('creates, lists and drops a role', async (test) => {
    need(ctx, test, 'principals', 'securityDdl');
    await apply(
      securityDdl(ctx, {
        kind: 'createPrincipal',
        principal: { name, kind: 'role', canLogin: false, attributes: {} },
      }),
    );
    let dropped = false;
    try {
      const names = (await optional(ctx).principals(ctx.session)).map((principal) => principal.name);
      expect(names).toContain(name);
      if (declared(ctx, 'privileges')) {
        const ref = ctx.ref('suite_customers');
        const grant = { principal: { name }, privilege: 'SELECT', grantable: false, grantor: null };
        await apply(
          securityDdl(ctx, { kind: 'grant', grants: [{ ...grant, object: { kind: 'object', ref } }] }),
        );
        const grants = await optional(ctx).privileges(ctx.session, { principal: { name } });
        expect(grants.every((entry) => entry.principal.name === name)).toBe(true);
        expect(
          grants.some(
            (entry) =>
              entry.privilege === 'SELECT' &&
              entry.object.kind === 'object' &&
              entry.object.ref.name === ref.name,
          ),
        ).toBe(true);
        await apply(
          securityDdl(ctx, { kind: 'revoke', grants: [{ ...grant, object: { kind: 'object', ref } }] }),
        );
      }
      await apply(securityDdl(ctx, { kind: 'dropPrincipal', name }));
      dropped = true;
      expect((await optional(ctx).principals(ctx.session)).map((principal) => principal.name)).not.toContain(
        name,
      );
    } finally {
      if (!dropped) await apply(securityDdl(ctx, { kind: 'dropPrincipal', name })).catch(() => undefined);
    }
  });

  it('lists the account it signs in as', async (test) => {
    need(ctx, test, 'principals');
    const { principal, limitedBy } = await optional(ctx).currentAccount(ctx.session);
    const listed = await optional(ctx).principals(ctx.session);
    const same = (host: string | null): boolean =>
      (host ?? '').toLowerCase() === (principal.host ?? '').toLowerCase();
    expect(listed.some((entry) => entry.name === principal.name && same(entry.host))).toBe(true);
    expect(limitedBy === null || limitedBy.length > 0).toBe(true);
  });

  it('never lists a password or its hash among the attributes', async (test) => {
    need(ctx, test, 'principals');
    for (const principal of await optional(ctx).principals(ctx.session))
      expect(secretAttributes(principal), principal.name).toEqual([]);
  });

  it('never shows a password in display text', (test) => {
    need(ctx, test, 'securityDdl');
    const password = "suite-Conf'Secret-42";
    const ops = [
      { kind: 'setPassword', name, password },
      {
        kind: 'createPrincipal',
        principal: { name, kind: 'user', canLogin: true, attributes: {}, password },
      },
    ] as const;
    for (const op of ops) {
      const { statements } = ctx.dialect.security?.(op) ?? { statements: [] };
      expect(statements.length, op.kind).toBeGreaterThan(0);
      for (const statement of statements) expect(statement.display, op.kind).not.toContain('Secret');
      expect(
        statements.some((statement) => statement.display.includes(PASSWORD_MASK)),
        op.kind,
      ).toBe(true);
    }
  });
}
