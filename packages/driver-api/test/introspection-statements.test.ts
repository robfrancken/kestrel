import { suiteError, type ObjectRef, type SchemaInfo } from '@suite/contracts';
import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  createFakeDriver,
  reportStatement,
  type ConnectParams,
  type IntrospectionStatement,
  type IntrospectOptions,
  type Introspector,
} from '../src';

// SQL-12: an introspector can report each catalog statement it sends, so the core can show it in the console log.

const params: ConnectParams = {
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
};

const collect = (): { statements: IntrospectionStatement[]; opts: IntrospectOptions } => {
  const statements: IntrospectionStatement[] = [];
  return { statements, opts: { onStatement: (s) => statements.push(s) } };
};

describe('Introspector options', () => {
  it('keeps introspectors written without options assignable', () => {
    const legacy: Pick<Introspector, 'schemas'> = {
      schemas: (database: string | null): Promise<SchemaInfo[]> => Promise.resolve(database ? [] : []),
    };
    expectTypeOf(legacy).toMatchTypeOf<Pick<Introspector, 'schemas'>>();
    expectTypeOf<Introspector['table']>().parameters.toEqualTypeOf<[ObjectRef, IntrospectOptions?]>();
  });
});

describe('reportStatement', () => {
  it('runs the statement without an observer', async () => {
    await expect(
      reportStatement(
        undefined,
        'SELECT 1',
        () => Promise.resolve(7),
        () => 1,
      ),
    ).resolves.toBe(7);
    await expect(
      reportStatement(
        {},
        'SELECT 1',
        () => Promise.resolve(7),
        () => 1,
      ),
    ).resolves.toBe(7);
  });

  it('reports the text, timing and row count of a statement that succeeds', async () => {
    const { statements, opts } = collect();
    const value = await reportStatement(
      opts,
      'SELECT * FROM pg_class WHERE relnamespace = $1',
      () => Promise.resolve(['a', 'b']),
      (rows) => rows.length,
    );
    expect(value).toEqual(['a', 'b']);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatchObject({
      sql: 'SELECT * FROM pg_class WHERE relnamespace = $1',
      status: 'ok',
      rowCount: 2,
      error: null,
    });
    expect(statements[0]?.durationMs).toBeGreaterThanOrEqual(0);
    expect(Number.isNaN(Date.parse(statements[0]?.startedAt ?? ''))).toBe(false);
  });

  it('reports a failed statement and rethrows its error', async () => {
    const { statements, opts } = collect();
    const boom = suiteError('QUERY_ERROR', 'relation "x" does not exist');
    await expect(
      reportStatement(
        opts,
        'SELECT 1 FROM x',
        () => Promise.reject(boom),
        () => 0,
      ),
    ).rejects.toBe(boom);
    expect(statements).toEqual([
      expect.objectContaining({ status: 'error', rowCount: null, error: 'relation "x" does not exist' }),
    ]);
  });

  it('reports a cancelled statement as cancelled', async () => {
    const { statements, opts } = collect();
    const cancelled = suiteError('CANCELLED', 'Cancelled');
    await expect(
      reportStatement(
        opts,
        'SELECT 1',
        () => Promise.reject(cancelled),
        () => 0,
      ),
    ).rejects.toBe(cancelled);
    expect(statements[0]?.status).toBe('cancelled');
  });

  it('ignores an observer that throws', async () => {
    const opts: IntrospectOptions = {
      onStatement: () => {
        throw new Error('observer broke');
      },
    };
    await expect(
      reportStatement(
        opts,
        'SELECT 1',
        () => Promise.resolve(1),
        () => 1,
      ),
    ).resolves.toBe(1);
  });
});

describe('FakeDriver introspector', () => {
  it('reports one statement per call before the call settles', async () => {
    const fake = createFakeDriver();
    const session = await fake.descriptor.connect(params, new AbortController().signal);
    const { introspector } = session;
    const scope = { database: 'postgres', schema: 'public' };
    const calls: [string, (opts: IntrospectOptions) => Promise<unknown>][] = [
      ['databases', (o) => introspector.databases(o)],
      ['schemas', (o) => introspector.schemas('postgres', o)],
      ['objects', (o) => introspector.objects(scope, undefined, o)],
      ['completion', (o) => introspector.completion(scope, o)],
      ['types', (o) => introspector.types('postgres', o)],
    ];
    for (const [method, call] of calls) {
      const { statements, opts } = collect();
      await call(opts);
      expect(statements, method).toEqual([
        expect.objectContaining({ sql: `SELECT fake_introspect('${method}')`, status: 'ok' }),
      ]);
    }
    await session.close();
  });

  it('reports a failed call as an error statement', async () => {
    const fake = createFakeDriver();
    const session = await fake.descriptor.connect(params, new AbortController().signal);
    const { statements, opts } = collect();
    const ref: ObjectRef = {
      connectionId: '',
      database: 'postgres',
      schema: 'public',
      name: 'nope',
      kind: 'table',
    };
    await expect(session.introspector.table(ref, opts)).rejects.toBeDefined();
    expect(statements).toEqual([
      expect.objectContaining({ sql: "SELECT fake_introspect('table')", status: 'error', rowCount: null }),
    ]);
    await session.close();
  });
});
