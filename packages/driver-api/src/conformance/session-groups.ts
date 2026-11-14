import { isSuiteError } from '@suite/contracts';
import { expect, it } from 'vitest';

import type { DriverSession } from '../types';
import { column, run, toNumber, type SuiteContext } from './context';

// Groups that exercise one session: connecting, errors, streaming, cancel, values, transactions, read-only,
// notices and time zones (spec 02 §7.6).

const expectCode = async (promise: Promise<unknown>, code: string): Promise<void> => {
  await expect(promise).rejects.toMatchObject({ code });
};

const hasField = (ctx: SuiteContext, key: string): boolean =>
  ctx.fixture.descriptor.info.fields.some((field) => field.key === key);

export function connectGroup(ctx: SuiteContext): void {
  it('reports server info and stays alive', () => {
    expect(ctx.session.server.version).toMatch(/\S/);
    expect(ctx.session.isAlive()).toBe(true);
  });

  it('reports the current database', async () => {
    const current = await ctx.session.currentDatabase();
    if (ctx.capabilities.multipleDatabases) expect(current).toBe(ctx.databaseName);
    else expect(current === null || typeof current === 'string').toBe(true);
  });

  it('closes a session', async () => {
    const session = await ctx.connect();
    await session.close();
    expect(session.isAlive()).toBe(false);
  });
}

export function errorsGroup(ctx: SuiteContext): void {
  it.skipIf(!hasField(ctx, 'password'))('maps a bad password to AUTH_FAILED', async () => {
    await expectCode(ctx.connect({ password: 'suite-conformance-wrong-password' }), 'AUTH_FAILED');
  });

  // An engine that accepts any database name at connect declares the case (WP 5.6).
  const anyDatabase = ctx.options.skipCases?.['errors.unknownDatabase'];
  it.skipIf(!hasField(ctx, 'database') || anyDatabase !== undefined)(
    anyDatabase === undefined
      ? 'maps an unknown database to DATABASE_NOT_FOUND'
      : `maps an unknown database to DATABASE_NOT_FOUND (skipped: ${anyDatabase})`,
    async () => {
      await expectCode(ctx.connect({}, `${ctx.databaseName}_missing`), 'DATABASE_NOT_FOUND');
    },
  );

  it('maps a syntax error to QUERY_ERROR with a position', async () => {
    const error: unknown = await run(ctx.session, 'SELEC 1').catch((e: unknown) => e);
    expect(isSuiteError(error)).toBe(true);
    expect(error).toMatchObject({ code: 'QUERY_ERROR' });
    const position = (error as { position?: { offset: number; line: number; column: number } }).position;
    expect(position).toBeDefined();
    expect(position?.offset).toBeGreaterThanOrEqual(0);
    expect(position?.offset).toBeLessThanOrEqual('SELEC 1'.length);
  });

  it('maps an unknown table to QUERY_ERROR', async () => {
    const sql = await ctx.dialect.select({
      ref: ctx.ref('suite_no_such_table'),
      columns: null,
      filters: null,
      sort: [],
      limit: 1,
      offset: 0,
    });
    await expectCode(run(ctx.session, sql), 'QUERY_ERROR');
  });

  it('keeps the session usable after an error', async () => {
    await run(ctx.session, 'SELEC 1').catch(() => undefined);
    const { rows } = await run(ctx.session, 'SELECT 1');
    expect(toNumber(rows[0]?.[0])).toBe(1);
  });
}

export function streamingGroup(ctx: SuiteContext): void {
  it('streams the big table in batches, awaiting each onRows (backpressure)', async () => {
    const batchSize = 1000;
    let total = 0;
    let columnCalls = 0;
    let rowsBeforeColumns = false;
    let overlapping = 0;
    let busy = false;
    let largest = 0;
    let batches = 0;
    const sql = await ctx.dialect.select({
      ref: ctx.ref('suite_big'),
      columns: null,
      filters: null,
      sort: [],
      limit: ctx.fixture.bigTableRows + 1,
      offset: 0,
    });
    const result = await ctx.session.execute(sql, {
      signal: new AbortController().signal,
      batchSize,
      onColumns: () => {
        columnCalls++;
      },
      async onRows(rows) {
        if (columnCalls === 0) rowsBeforeColumns = true;
        if (busy) overlapping++;
        busy = true;
        total += rows.length;
        largest = Math.max(largest, rows.length);
        // A slow consumer: the driver must wait instead of piling up batches.
        if (++batches % 10 === 0) await new Promise((resolve) => setTimeout(resolve, 1));
        busy = false;
      },
    });
    expect(result.returnedRows).toBe(true);
    expect(columnCalls).toBe(1);
    expect(rowsBeforeColumns).toBe(false);
    expect(overlapping).toBe(0);
    expect(largest).toBeLessThanOrEqual(batchSize);
    expect(total).toBe(ctx.fixture.bigTableRows);
  });
}

/** Starts a 2-second sleep on `session`, aborts its signal after 300 ms, and expects it to end CANCELLED. */
export async function expectAbortToCancel(ctx: SuiteContext, session: DriverSession): Promise<void> {
  const controller = new AbortController();
  const running = session
    .execute(ctx.fixture.sleepSql(2), {
      signal: controller.signal,
      batchSize: 1,
      onColumns: () => undefined,
      onRows: () => Promise.resolve(),
    })
    .then(
      () => null,
      (error: unknown) => error,
    );
  await new Promise((resolve) => setTimeout(resolve, 300));
  controller.abort();
  expect(await running).toMatchObject({ code: 'CANCELLED' });
}

/**
 * Starts a 30-second sleep on `session`, cancels it through `descriptor.cancel` with `connectAux`, and expects it
 * to end CANCELLED within 1 s with the session still usable.
 */
export async function expectCancelWithinOneSecond(
  ctx: SuiteContext,
  session: DriverSession,
  connectAux: () => Promise<DriverSession>,
): Promise<void> {
  const running = run(session, ctx.fixture.sleepSql(30)).then(
    () => null,
    (error: unknown) => error,
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  const started = performance.now();
  await ctx.fixture.descriptor.cancel(session, connectAux);
  const error = await running;
  expect(performance.now() - started).toBeLessThan(1000);
  expect(error).toMatchObject({ code: 'CANCELLED' });
  const { rows } = await run(session, 'SELECT 1');
  expect(toNumber(rows[0]?.[0])).toBe(1);
}

export function cancelGroup(ctx: SuiteContext): void {
  it('cancels a 30-second sleep within 1 s and keeps the session usable', async () => {
    await expectCancelWithinOneSecond(ctx, await ctx.connect(), () => ctx.connect());
  });
}

/** The newest `suite_types` row's value in `column`, and its kind, as the driver reads it back. */
async function newestTypeValue(ctx: SuiteContext, column: string) {
  const sql = await ctx.dialect.select({
    ref: ctx.ref('suite_types'),
    columns: [column],
    filters: null,
    sort: [{ column: 'id', direction: 'desc' }],
    limit: 1,
    offset: 0,
  });
  const { columns, rows } = await run(ctx.session, sql);
  return { value: rows[0]?.[0], kind: columns[0]?.kind };
}

export function typeSamplesGroup(ctx: SuiteContext): void {
  const samples = ctx.fixture.typeSamples;
  it.skipIf(samples.length === 0)('has type samples', () => {
    expect(samples.length).toBeGreaterThan(0);
  });
  for (const sample of samples) {
    it(`round-trips ${sample.column} exactly`, async () => {
      await run(ctx.session, sample.insertSql);
      expect(await newestTypeValue(ctx, sample.column)).toEqual({
        value: sample.expected,
        kind: sample.kind,
      });
    });
  }
}

const ADVERSARIAL: { name: string; value: string }[] = [
  { name: 'single quotes', value: "it's 'quoted'" },
  { name: 'double quotes', value: 'say "hi"' },
  { name: 'backslashes', value: 'C:\\path\\to\\ \\n \\\\' },
  { name: 'backslash before a quote', value: "\\' OR 1=1 --" },
  { name: 'NUL', value: 'a\u0000b' },
  { name: 'emoji', value: '🦄 unicorn 👩‍💻' },
  { name: 'CJK', value: '表格データ 데이터' },
  { name: '1 MB of text', value: 'x'.repeat(1_000_000) },
];

export function literalsGroup(ctx: SuiteContext): void {
  for (const { name, value } of ADVERSARIAL) {
    it(`round-trips ${name} through Dialect.literal`, async () => {
      let literal: string;
      try {
        literal = ctx.dialect.literal(value);
      } catch (error) {
        // "NUL where allowed": an engine that can't store NUL refuses it up front.
        expect(name).toBe('NUL');
        expect(error).toMatchObject({ code: 'INVALID_INPUT' });
        return;
      }
      const { rows } = await run(ctx.session, `SELECT ${literal} AS ${ctx.dialect.quoteIdentifier('v')}`);
      expect(rows[0]?.[0]).toBe(value);
    });
  }
}

export function nullVsEmptyGroup(ctx: SuiteContext): void {
  it('keeps NULL distinct from an empty string', async () => {
    const q = (name: string): string => ctx.dialect.quoteIdentifier(name);
    const { rows } = await run(
      ctx.session,
      `SELECT ${ctx.dialect.literal(null)} AS ${q('a')}, ${ctx.dialect.literal('')} AS ${q('b')}`,
    );
    expect(rows[0]).toEqual([null, '']);
  });
}

export const rowsProbe = (ctx: SuiteContext) =>
  ctx.table(
    'suite_probe_rows',
    [column('id', 'integer', false), column('name', 'varchar(100)')],
    [{ id: 1, name: 'one' }],
  );

export function transactionsGroup(ctx: SuiteContext): void {
  it('tracks BEGIN and ROLLBACK, and rolls back writes', async () => {
    const ref = await rowsProbe(ctx);
    const session = ctx.session;
    expect(session.transactionState()).toBe('idle');
    await run(session, 'BEGIN');
    expect(session.transactionState()).toBe('active');
    await ctx.change(ref, [{ op: 'insert', values: { id: 900, name: 'rolled back' } }]);
    await run(session, 'ROLLBACK');
    expect(session.transactionState()).toBe('idle');
    expect((await ctx.values(ref, 'id', 'id')).map(toNumber)).not.toContain(900);
  });

  it('reports an error inside a transaction, and ROLLBACK ends it', async () => {
    const session = ctx.session;
    await run(session, 'BEGIN');
    await run(session, 'SELEC 1').catch(() => undefined);
    expect(['active', 'failed']).toContain(session.transactionState());
    await run(session, 'ROLLBACK');
    expect(session.transactionState()).toBe('idle');
  });
}

export function readOnlyGroup(ctx: SuiteContext): void {
  it('rejects writes in a read-only session with READ_ONLY_VIOLATION and still reads', async () => {
    const ref = await rowsProbe(ctx);
    const session = await ctx.connect({ readOnly: true });
    const structure = await session.introspector.table(ref);
    const [insert = ''] = await ctx.dialect.rowChanges({
      ref,
      structure,
      keyColumns: ['id'],
      changes: [{ op: 'insert', values: { id: 901, name: 'nope' } }],
      returning: false,
    });
    await expectCode(run(session, insert), 'READ_ONLY_VIOLATION');
    expect((await ctx.values(ref, 'id', 'id', session)).map(toNumber)).toContain(1);
  });
}

export function noticesGroup(ctx: SuiteContext): void {
  const notice = ctx.options.notice;
  it.skipIf(!notice)('passes notices to onNotice', async () => {
    if (!notice) return;
    const { notices } = await run(ctx.session, notice.sql);
    expect(notices).toContain(notice.message);
  });
}

export function timestampsGroup(ctx: SuiteContext): void {
  const samples = ctx.fixture.typeSamples.filter((s) => s.kind === 'timestamp');
  const setZone = ctx.options.setTimeZoneSql
    ? (zone: string) => ctx.options.setTimeZoneSql?.(zone) ?? ''
    : null;
  it.skipIf(!setZone || samples.length === 0)(
    'reads timestamps unshifted in a session with another time zone',
    async () => {
      if (!setZone) return;
      const other = await ctx.connect();
      await run(other, setZone('Pacific/Kiritimati'));
      for (const sample of samples) {
        await run(ctx.session, sample.insertSql);
        const sql = await ctx.dialect.select({
          ref: ctx.ref('suite_types'),
          columns: [sample.column],
          filters: null,
          sort: [{ column: 'id', direction: 'desc' }],
          limit: 1,
          offset: 0,
        });
        const { rows } = await run(other, sql);
        expect(rows[0]?.[0]).toEqual(sample.expected);
      }
    },
  );
}

/**
 * Bind parameters (WP 4.1, for WP 5.13): with `Dialect.parameterStyle` the core binds values instead of inlining
 * them, so each type sample bound to a placeholder must come back unchanged, and a value is never read as SQL.
 * Skipped when the dialect has none: the core then inlines values with `literal()`.
 */
export function bindParametersGroup(ctx: SuiteContext): void {
  const placeholder = (n: number): string => (ctx.dialect.parameterStyle === 'dollarNumber' ? `$${n}` : '?');
  const skipUnsupported = (skip: (note: string) => void): void => {
    if (ctx.dialect.parameterStyle === undefined) skip('not supported: the dialect has no parameterStyle');
  };
  for (const sample of ctx.fixture.typeSamples) {
    // Into the sample's typed column, not a bare `SELECT $1`, which Postgres and mysql2 return as text.
    it(`binds ${sample.column} into its column and reads it back unchanged`, async ({ skip }) => {
      skipUnsupported(skip);
      const table = ctx.dialect.qualify(ctx.ref('suite_types'));
      const column = ctx.dialect.quoteIdentifier(sample.column);
      await run(ctx.session, `INSERT INTO ${table} (${column}) VALUES (${placeholder(1)})`, undefined, [
        sample.expected,
      ]);
      expect(await newestTypeValue(ctx, sample.column)).toEqual({
        value: sample.expected,
        kind: sample.kind,
      });
    });
  }
  it('binds several parameters in order, and never reads one as SQL', async ({ skip }) => {
    skipUnsupported(skip);
    const values = ["' OR 1=1 --", "x', 'y", 'NULL'];
    const sql = `SELECT ${values.map((_, i) => `${placeholder(i + 1)} AS ${ctx.dialect.quoteIdentifier(`v${i}`)}`).join(', ')}`;
    const { rows } = await run(ctx.session, sql, undefined, values);
    expect(rows).toEqual([values]);
  });
}
