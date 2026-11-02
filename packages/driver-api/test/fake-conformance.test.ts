import { isSuiteError, suiteError } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  CONFORMANCE_CASES,
  CONFORMANCE_GROUPS,
  runConformanceSuite,
  type ConformanceGroup,
} from '../src/conformance';
import {
  createFakeDriver,
  fakeConformanceFixture,
  fakeSql,
  type ConformanceFixture,
  type Dialect,
  type DriverDescriptor,
} from '../src';

// FakeDriver runs the whole shared suite (WP 0.2 acceptance criterion 5). It needs no Docker, so unlike the real
// drivers' *.conformance.test.ts files this one runs in `pnpm test`. The fixture lives in src (WP 5.1), so the core can run
// the same suite through the external driver adapter.
const createFakeFixture = (
  options: Parameters<typeof fakeConformanceFixture>[1] = {},
): { fixture: ConformanceFixture } => ({
  fixture: fakeConformanceFixture(createFakeDriver({ password: 'fake-secret', speaksHttp: true }), options),
});
const { fixture } = createFakeFixture();

runConformanceSuite(fixture, {
  env: { label: 'in-memory', host: null, port: null, user: null, password: null, tempDir: null },
  databaseName: 'suite_2610020000fake_conformance',
  // A fake statement is always one statement; its JSON trailer may contain semicolons.
  splitStatements: (sql) => [sql],
  notice: { sql: fakeSql.notice('hello from fake'), message: 'hello from fake' },
  setTimeZoneSql: (zone) => `SET TIME ZONE '${zone}'`,
  introspectionStatements: true,
  bulkTables: true,
  socketFactory: true,
  fetch: true,
});

/** Skips every group but `only`, which the runs below check one declared case in; the first run covers the rest. */
const onlyGroup = (only: ConformanceGroup): Partial<Record<ConformanceGroup, string>> =>
  Object.fromEntries(
    CONFORMANCE_GROUPS.filter((group) => group !== only).map((group) => [group, 'the first run covers it']),
  );

describe('declared conformance cases (WP 5.4)', () => {
  it('lists the cases a run can declare', () => {
    expect(CONFORMANCE_CASES).toEqual([
      'structure.addForeignKey',
      'introspection.foreignKeyCascade',
      'errors.unknownDatabase',
      'structure.addIndex',
      'introspection.foreignKeys',
      'introspection.uniques',
    ]);
  });
});

// A driver that can't add a foreign key to an existing table (DuckDB) declares the case: the rest of the structure
// group still runs, and the case is skipped with its reason instead of failing.
const { fixture: noForeignKeys } = createFakeFixture();
const base = noForeignKeys.descriptor;
const descriptor: DriverDescriptor = {
  ...base,
  createDialect(server) {
    const dialect = base.createDialect(server);
    const structure: Dialect['structure'] = (op, current) => {
      if (op.kind === 'alterTable' && op.changes.some((change) => change.kind === 'addForeignKey'))
        throw suiteError('UNSUPPORTED', 'This engine cannot add a foreign key to an existing table');
      return dialect.structure(op, current);
    };
    return Object.assign(Object.create(dialect) as Dialect, { structure });
  },
};

runConformanceSuite(
  { ...noForeignKeys, descriptor },
  {
    env: { label: 'no foreign keys', host: null, port: null, user: null, password: null, tempDir: null },
    databaseName: 'suite_2610230000fake_skip_cases',
    splitStatements: (sql) => [sql],
    skip: onlyGroup('structure'),
    skipCases: { 'structure.addForeignKey': 'cannot add a foreign key to an existing table' },
  },
);

// An engine without cascading foreign keys (DuckDB) creates suite_orders' key with no delete action and declares the
// case: the introspection group still runs, and the case checks the key reports no action instead of CASCADE.
const { fixture: noCascade } = createFakeFixture({ ordersOnDelete: 'noAction' });

runConformanceSuite(noCascade, {
  env: {
    label: 'no cascading foreign keys',
    host: null,
    port: null,
    user: null,
    password: null,
    tempDir: null,
  },
  databaseName: 'suite_2610230000fake_no_cascade',
  splitStatements: (sql) => [sql],
  skip: onlyGroup('introspection'),
  skipCases: { 'introspection.foreignKeyCascade': 'no cascading foreign keys' },
});

// An engine that accepts any database name at connect, and errors only when a name resolves (CockroachDB, WP 5.6),
// declares the case: the rest of the errors group still runs, and the unknown-database test is skipped with its reason.
// This fake connects to no database instead of failing, so the run fails unless the case is skipped.
const { fixture: anyDatabase } = createFakeFixture();
const strict = anyDatabase.descriptor;
const lenient: DriverDescriptor = {
  ...strict,
  connect: (params, signal) =>
    strict.connect(params, signal).catch((error: unknown) => {
      if (isSuiteError(error) && error.code === 'DATABASE_NOT_FOUND')
        return strict.connect({ ...params, database: null }, signal);
      throw error;
    }),
};

runConformanceSuite(
  { ...anyDatabase, descriptor: lenient },
  {
    env: { label: 'any database name', host: null, port: null, user: null, password: null, tempDir: null },
    databaseName: 'suite_2610290000fake_any_database',
    splitStatements: (sql) => [sql],
    skip: onlyGroup('errors'),
    skipCases: { 'errors.unknownDatabase': 'accepts any database name at connect' },
  },
);

// An engine without foreign keys or unique constraints (ClickHouse, WP 5.5) creates neither in its fixture and declares
// both cases: the introspection group still runs, and each case checks the table reports none instead. The cascade test,
// about a key there isn't, is skipped.
const { fixture: noKeys } = createFakeFixture({ foreignKeys: false, uniques: false });

runConformanceSuite(noKeys, {
  env: {
    label: 'no foreign keys or uniques',
    host: null,
    port: null,
    user: null,
    password: null,
    tempDir: null,
  },
  databaseName: 'suite_2611020000fake_no_keys',
  splitStatements: (sql) => [sql],
  skip: onlyGroup('introspection'),
  skipCases: {
    'introspection.foreignKeys': 'no foreign keys',
    'introspection.uniques': 'no unique constraints',
  },
});

// An engine that can't add a plain index (ClickHouse, WP 5.5) declares the case: the rest of the structure group still
// runs, and the case checks that the dialect refuses an added plain index with UNSUPPORTED. This fake refuses one, so the run passes only
// with the case declared; the full check would fail on the refusal.
const { fixture: noIndexes } = createFakeFixture();
const indexed = noIndexes.descriptor;
const withoutIndexes: DriverDescriptor = {
  ...indexed,
  createDialect(server) {
    const dialect = indexed.createDialect(server);
    const structure: Dialect['structure'] = (op, current) => {
      if (op.kind === 'alterTable' && op.changes.some((change) => change.kind === 'addIndex'))
        throw suiteError('UNSUPPORTED', 'This engine has no indexes');
      return dialect.structure(op, current);
    };
    return Object.assign(Object.create(dialect) as Dialect, { structure });
  },
};

runConformanceSuite(
  { ...noIndexes, descriptor: withoutIndexes },
  {
    env: { label: 'no indexes', host: null, port: null, user: null, password: null, tempDir: null },
    databaseName: 'suite_2611020000fake_no_indexes',
    splitStatements: (sql) => [sql],
    skip: onlyGroup('structure'),
    skipCases: { 'structure.addIndex': 'no plain indexes' },
  },
);

// Review of #484: an engine without foreign keys or plain indexes (ClickHouse) declares both cases, and the bulkTables
// group then adds its 20 tables with neither and expects none back. This fake refuses a table created with either, as
// such an engine's dialect does, so the run passes only when the group leaves them out.
const { fixture: noKeysOrIndexes } = createFakeFixture({ foreignKeys: false, uniques: false });
const keyed = noKeysOrIndexes.descriptor;
const withoutKeysOrIndexes: DriverDescriptor = {
  ...keyed,
  createDialect(server) {
    const dialect = keyed.createDialect(server);
    const structure: Dialect['structure'] = (op, current) => {
      if (op.kind === 'createTable' && (op.table.indexes.length > 0 || op.table.foreignKeys.length > 0))
        throw suiteError('UNSUPPORTED', 'This engine has no foreign keys or plain indexes');
      return dialect.structure(op, current);
    };
    return Object.assign(Object.create(dialect) as Dialect, { structure });
  },
};

runConformanceSuite(
  { ...noKeysOrIndexes, descriptor: withoutKeysOrIndexes },
  {
    env: {
      label: 'bulk tables without keys or indexes',
      host: null,
      port: null,
      user: null,
      password: null,
      tempDir: null,
    },
    databaseName: 'suite_2611020000fake_bulk_no_keys',
    splitStatements: (sql) => [sql],
    skip: onlyGroup('bulkTables'),
    skipCases: {
      'introspection.foreignKeys': 'no foreign keys',
      'structure.addIndex': 'no plain indexes',
    },
    introspectionStatements: true,
    bulkTables: true,
  },
);
