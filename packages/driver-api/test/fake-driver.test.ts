import type { CellValue, SuiteError } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createFakeDialect, createFakeDriver, fakeSql, type ConnectParams, type DriverSession } from '../src';

// FakeDriver's own behaviour beyond the shared suite: the knobs core tests use (latency, failure injection, lost
// connections, timeouts, aborts) and the readable SQL its dialect writes.

const params = (overrides: Partial<ConnectParams> = {}): ConnectParams => ({
  host: null,
  port: null,
  socketPath: null,
  user: 'u',
  password: null,
  database: 'postgres',
  file: null,
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'TestApp',
  connectTimeoutMs: 1000,
  statementTimeoutMs: null,
  ...overrides,
});

async function query(
  session: DriverSession,
  sql: string,
  signal = new AbortController().signal,
  params?: readonly CellValue[],
) {
  const rows: CellValue[][] = [];
  const result = await session.execute(sql, {
    signal,
    params,
    batchSize: 100,
    onColumns: () => undefined,
    onRows: (batch) => {
      rows.push(...batch);
      return Promise.resolve();
    },
  });
  return { rows, result };
}

const open = async (overrides: Partial<ConnectParams> = {}) => {
  const fake = createFakeDriver();
  const session = await fake.descriptor.connect(params(overrides), new AbortController().signal);
  return { fake, session };
};

describe('FakeDriver', () => {
  it('fails the next connect once with an injected error', async () => {
    const fake = createFakeDriver();
    const error: SuiteError = { code: 'CONNECTION_REFUSED', message: 'refused', retryable: true };
    fake.server.failures.connect = error;
    await expect(fake.descriptor.connect(params(), new AbortController().signal)).rejects.toMatchObject(
      error,
    );
    await expect(fake.descriptor.connect(params(), new AbortController().signal)).resolves.toBeDefined();
  });

  it('fails statements an injected matcher picks', async () => {
    const { fake, session } = await open();
    fake.server.failures.execute = (sql) =>
      sql.includes('42')
        ? { code: 'QUERY_ERROR', message: 'boom', engineCode: 'XX000', retryable: false }
        : null;
    await expect(query(session, 'SELECT 42')).rejects.toMatchObject({ code: 'QUERY_ERROR', message: 'boom' });
    await expect(query(session, 'SELECT 1')).resolves.toMatchObject({ rows: [[1]] });
  });

  it('adds latency to every statement', async () => {
    const { fake, session } = await open();
    fake.server.options.latencyMs = 60;
    const started = performance.now();
    await query(session, 'SELECT 1');
    expect(performance.now() - started).toBeGreaterThanOrEqual(55);
  });

  it('fails running and later statements with CONNECTION_LOST when the server drops sessions', async () => {
    const { fake, session } = await open();
    const running = query(session, fakeSql.sleep(5));
    await new Promise((resolve) => setTimeout(resolve, 20));
    fake.server.dropAllSessions();
    await expect(running).rejects.toMatchObject({ code: 'CONNECTION_LOST', retryable: true });
    expect(session.isAlive()).toBe(false);
    await expect(query(session, 'SELECT 1')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    expect(fake.server.openSessions()).toBe(0);
  });

  it('cancels a statement when its signal aborts', async () => {
    const { session } = await open();
    const controller = new AbortController();
    const running = query(session, fakeSql.sleep(5), controller.signal);
    setTimeout(() => controller.abort(), 20);
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED', engineCode: '57014' });
  });

  it('times out a statement that runs past statementTimeoutMs', async () => {
    const { session } = await open({ statementTimeoutMs: 30 });
    await expect(query(session, fakeSql.sleep(5))).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('reports a syntax error on a later line with its line and column', async () => {
    const { session } = await open();
    await expect(query(session, 'SELECT 1,\n  oops')).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      position: { offset: 12, line: 2, column: 3 },
    });
  });

  it('refuses a second statement while one is running', async () => {
    const { session } = await open();
    const running = query(session, fakeSql.sleep(0.05));
    await expect(query(session, 'SELECT 1')).rejects.toMatchObject({ code: 'INTERNAL' });
    await running;
  });

  it('binds ? parameters in order, never as SQL, and leaves a quoted ? alone', async () => {
    const { session } = await open();
    const big: CellValue = { $t: 'bigint', v: '9007199254740993' };
    const sneaky = "x', 'y";
    const { rows } = await query(session, "SELECT ?, '?' AS q, ? AS b, ?", undefined, [big, true, sneaky]);
    expect(rows).toEqual([[big, '?', true, sneaky]]);
  });

  it('rejects INVALID_INPUT when the parameters and placeholders differ in number', async () => {
    const { session } = await open();
    const invalid = { code: 'INVALID_INPUT' };
    await expect(query(session, 'SELECT ?, ?', undefined, [1])).rejects.toMatchObject(invalid);
    await expect(query(session, 'SELECT ?', undefined, [1, 2])).rejects.toMatchObject(invalid);
    await expect(query(session, 'SELECT ?')).rejects.toMatchObject(invalid);
    await expect(query(session, 'BEGIN', undefined, [1])).rejects.toMatchObject(invalid);
    await expect(query(session, fakeSql.sleep(0), undefined, [1])).rejects.toMatchObject(invalid);
    const ref = { schema: 'public', name: 'never_made' };
    await expect(query(session, fakeSql.generate(ref, 1), undefined, [1])).rejects.toMatchObject(invalid);
    await expect(query(session, fakeSql.generate(ref, 1))).resolves.toBeDefined();
  });

  it('parses fake:// URLs without keeping the password', () => {
    const { descriptor } = createFakeDriver();
    expect(descriptor.parseUrl('fake://ada:secret@localhost/shop')).toEqual({
      draft: { engine: 'fake', user: 'ada', database: 'shop' },
      warnings: ['The password in the URL was ignored; enter it in the password field.'],
    });
    expect(() => descriptor.parseUrl('postgres://x')).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });
});

describe('the fake dialect', () => {
  const dialect = createFakeDialect();
  const ref = { connectionId: '', database: null, schema: 'public', name: 'we"ird', kind: 'table' as const };

  it('binds positional ? parameters (WP 4.1, for WP 5.13)', () => {
    expect(dialect.parameterStyle).toBe('questionMark');
  });

  it('quotes every identifier and escapes literals', () => {
    expect(dialect.quoteIdentifier('a"b')).toBe('"a""b"');
    expect(dialect.qualify(ref)).toBe('"public"."we""ird"');
    expect(dialect.literal("it's")).toBe("'it''s'");
    expect(dialect.literal(null)).toBe('NULL');
    expect(dialect.literal({ $default: true })).toBe('DEFAULT');
    expect(dialect.literal({ $t: 'date', v: '2026-09-30' })).toBe("DATE '2026-09-30'");
    expect(() => dialect.literal({ $t: 'binary', size: 3, hex: 'abc' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('writes readable SELECTs with escaped LIKE patterns', () => {
    const sql = dialect.select({
      ref,
      columns: ['id'],
      filters: {
        type: 'group',
        id: 'g',
        enabled: true,
        op: 'and',
        items: [
          { type: 'condition', id: 'c', enabled: true, column: 'name', operator: 'contains', value: '50%_' },
        ],
      },
      sort: [{ column: 'id', direction: 'desc' }],
      limit: 10,
      offset: 20,
    });
    expect(sql.split('\n')[0]).toBe(
      `SELECT "id" FROM "public"."we""ird" WHERE "name" ILIKE '%50\\%\\_%' ESCAPE '\\' ORDER BY "id" DESC LIMIT 10 OFFSET 20`,
    );
  });
});
