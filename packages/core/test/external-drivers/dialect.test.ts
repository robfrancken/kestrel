import type { EditValue, ObjectRef, StructureOperation, TableStructure } from '@suite/contracts';
import { createFakeDialect, FAKE_DIALECT_PROFILE } from '@suite/driver-api';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createProfileDialect, type RemoteBuilders } from '#core/external-drivers/adapter/dialect';
import { BUILDER_TIMEOUT_MS } from '#core/external-drivers/limits';
import { createSecretSet } from '#core/external-drivers/secrets';
import { scriptedDriver } from './scripted';

// The profile dialect (WP 5.1 PR 2, plan §3.4.3, §3.5, review focus 2): quoting and literals come from the profile and
// match the fake's own dialect, which FAKE_DIALECT_PROFILE describes. The driver builds select, count, rowChanges and
// structure, and the core refuses what it shouldn't have built before the gate sees it.

afterEach(() => {
  vi.useRealTimers();
});

const fake = createFakeDialect();
const remote = (
  answers: Partial<{ select: string; count: string; rowChanges: string[]; structure: string[] }>,
) =>
  ({
    select: () => Promise.resolve(answers.select ?? 'SELECT 1'),
    count: () => Promise.resolve(answers.count ?? 'SELECT COUNT(*) FROM t'),
    rowChanges: () => Promise.resolve(answers.rowChanges ?? []),
    structure: () =>
      Promise.resolve({ statements: answers.structure ?? [], warnings: [], transactional: true }),
  }) satisfies RemoteBuilders;
/** No secrets in these cases: the redaction is checked through a driver, in errors.test.ts. */
const plain = (text: string): string => text;
const profile = createProfileDialect('fake', FAKE_DIALECT_PROFILE, remote({}), plain);

const ref = (name: string, schema: string | null = 'public'): ObjectRef => ({
  connectionId: '',
  database: 'app',
  schema,
  name,
  kind: 'table',
});

const SAMPLES: EditValue[] = [
  null,
  true,
  false,
  42,
  -1.5,
  '',
  "it's",
  'back\\slash',
  { $default: true },
  { $t: 'bigint', v: '9007199254740993' },
  { $t: 'decimal', v: '1234.5678' },
  { $t: 'date', v: '2026-09-30' },
  { $t: 'time', v: '13:45:00.123456+02' },
  { $t: 'timestamp', v: '2026-09-30 14:03:11.123', tz: false },
  { $t: 'timestamp', v: '2026-09-30 14:03:11.123+00', tz: true },
  { $t: 'interval', v: '1 day' },
  { $t: 'json', v: '{"a":"it\'s"}' },
  { $t: 'bytes', base64: 'yv66vg==' },
  { $t: 'other', v: '(1,2)', typeName: 'point' },
];

describe('the profile’s synchronous methods', () => {
  it.each(['suite_customers', 'Weird "Name" Tbl', 'a""b', ''])(
    'quotes and qualifies %j as the fake does',
    (name) => {
      expect(profile.quoteIdentifier(name)).toBe(fake.quoteIdentifier(name));
      expect(profile.qualify(ref(name))).toBe(fake.qualify(ref(name)));
      expect(profile.qualify({ ...ref(name), kind: 'schema' })).toBe(
        fake.qualify({ ...ref(name), kind: 'schema' }),
      );
    },
  );

  it.each(SAMPLES.map((value) => [JSON.stringify(value), value] as const))(
    'writes %s as the fake does',
    (_, value) => {
      expect(profile.literal(value)).toBe(fake.literal(value));
    },
  );

  it('refuses what has no literal: NaN, a preview, an array, a kind without a rule, a number that isn’t one', () => {
    for (const value of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      { $t: 'binary', size: 4, hex: 'cafe' },
      { $t: 'large', kind: 'text', size: 9, preview: 'x' },
      { $t: 'array', v: [1] },
      { $t: 'bigint', v: '1; DROP TABLE t' },
    ] as EditValue[])
      expect(() => profile.literal(value), JSON.stringify(value)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
    const bare = createProfileDialect('x', { ...FAKE_DIALECT_PROFILE, literals: {} }, remote({}), plain);
    expect(() => bare.literal({ $t: 'date', v: '2026-01-01' })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('escapes backslashes and writes the national prefix when the profile says', () => {
    const mysqlish = createProfileDialect(
      'x',
      {
        ...FAKE_DIALECT_PROFILE,
        sqlToolsDialect: 'mysql',
        identifier: { open: '`', close: '`' },
        string: { backslashEscapes: true, nationalPrefix: 'N' },
        booleans: { true: '1', false: '0' },
        qualify: { database: true, schema: false },
      },
      remote({}),
      plain,
    );
    expect(mysqlish.literal("a\\'b")).toBe("N'a\\\\''b'");
    expect(mysqlish.literal(true)).toBe('1');
    expect(mysqlish.quoteIdentifier('a`b')).toBe('`a``b`');
    expect(mysqlish.qualify(ref('t'))).toBe('`app`.`t`');
  });

  it('explains with the prefix, and carries the profile’s catalog, lexer and parameter style', () => {
    expect(profile.explain('SELECT 1')).toBe(fake.explain('SELECT 1'));
    expect(profile.typeCatalog()).toEqual(fake.typeCatalog());
    expect(profile).toMatchObject({
      sqlToolsDialect: 'postgres',
      formatterLanguage: 'postgresql',
      parameterStyle: 'questionMark',
    });
  });
});

const TABLE = { ref: ref('t'), columns: [] } as unknown as TableStructure;
const rowInput = (changes: number) => ({
  ref: ref('t'),
  structure: TABLE,
  keyColumns: ['id'],
  changes: Array.from({ length: changes }, () => ({ op: 'insert' as const, values: { id: 1 } })),
  returning: false,
});
const internal: unknown = expect.objectContaining({ code: 'INTERNAL' });

describe('what the driver builds', () => {
  const select = { ref: ref('t'), columns: null, filters: null, sort: [], limit: 10, offset: 0 };

  it('a select that is a DELETE, or two statements, is refused', async () => {
    await expect(
      createProfileDialect('fake', FAKE_DIALECT_PROFILE, remote({ select: 'DELETE FROM t' }), plain).select(
        select,
      ),
    ).rejects.toEqual(internal);
    await expect(
      createProfileDialect(
        'fake',
        FAKE_DIALECT_PROFILE,
        remote({ select: 'SELECT 1; DROP TABLE t' }),
        plain,
      ).select(select),
    ).rejects.toEqual(internal);
    await expect(
      createProfileDialect(
        'fake',
        FAKE_DIALECT_PROFILE,
        remote({ count: 'UPDATE t SET a = 1' }),
        plain,
      ).count({
        ref: ref('t'),
        filters: null,
      }),
    ).rejects.toEqual(internal);
  });

  // Review of #480 (later item, WP 5.1 PR 6): SQL the driver built never carries a secret its sessions hold, so a
  // driver can't smuggle the password into a statement the core runs, logs or keeps in history.
  it('built SQL holding a secret a session holds is refused, without the secret in the error', async () => {
    const secrets = createSecretSet();
    secrets.add(['s3cret-canary']);
    const holding = (built: Parameters<typeof remote>[0]) =>
      createProfileDialect('fake', FAKE_DIALECT_PROFILE, remote(built), secrets.redact, secrets.holds);
    const refusal = await Promise.resolve()
      .then(() => holding({ select: "SELECT 's3cret-canary' FROM t" }).select(select))
      .catch((error: unknown) => error);
    expect(refusal).toEqual(internal);
    expect(JSON.stringify(refusal)).not.toContain('s3cret-canary');
    await expect(
      holding({ rowChanges: ["INSERT INTO t (p) VALUES ('s3cret-canary')"] }).rowChanges(rowInput(1)),
    ).rejects.toEqual(internal);
    await expect(
      holding({ structure: ["ALTER TABLE t COMMENT 'x s3cret-canary'"] }).structure(
        { kind: 'dropObject', ref: ref('t'), cascade: false },
        null,
      ),
    ).rejects.toEqual(internal);
    await expect(holding({ select: 'SELECT * FROM t' }).select(select)).resolves.toBe('SELECT * FROM t');
  });

  // Review of #493, M2: a secret that is also in what the core sent (a database or column named like the password) is
  // the core's own text coming back, not the driver smuggling it in.
  it('built SQL holding a secret the core itself sent in the request is fine', async () => {
    const secrets = createSecretSet();
    secrets.add(['postgres-shared']);
    const dialect = createProfileDialect(
      'fake',
      FAKE_DIALECT_PROFILE,
      remote({ select: 'SELECT "postgres-shared" FROM t' }),
      secrets.redact,
      secrets.holds,
    );
    await expect(dialect.select({ ...select, columns: ['postgres-shared'] })).resolves.toBe(
      'SELECT "postgres-shared" FROM t',
    );
    await expect(dialect.select(select)).rejects.toEqual(internal);
  });

  it('a read keeps its comments', async () => {
    const sql = 'SELECT * FROM t -- fake:{"op":"select;"}';
    await expect(
      createProfileDialect('fake', FAKE_DIALECT_PROFILE, remote({ select: sql }), plain).select(select),
    ).resolves.toBe(sql);
  });

  it('a rowChanges string with two statements, a read, or too many strings is refused', async () => {
    const dialect = (statements: string[]) =>
      createProfileDialect('fake', FAKE_DIALECT_PROFILE, remote({ rowChanges: statements }), plain);
    await expect(dialect(['UPDATE t SET a = 1; DROP TABLE t']).rowChanges(rowInput(1))).rejects.toEqual(
      internal,
    );
    await expect(dialect(['SELECT * FROM t']).rowChanges(rowInput(1))).rejects.toEqual(internal);
    await expect(
      dialect(Array.from({ length: 7 }, () => 'DELETE FROM t WHERE id = 1')).rowChanges(rowInput(1)),
    ).rejects.toEqual(internal);
    await expect(dialect(['INSERT INTO t (id) VALUES (1)']).rowChanges(rowInput(1))).resolves.toHaveLength(1);
  });

  it('a structure string ending in ; DROP TABLE x, 1,001 statements, or a 1 MiB + 1 statement is refused', async () => {
    const dialect = (statements: string[]) =>
      createProfileDialect('fake', FAKE_DIALECT_PROFILE, remote({ structure: statements }), plain);
    const op = { kind: 'dropObject', ref: ref('t'), cascade: false } as StructureOperation;
    await expect(dialect(['ALTER TABLE t ADD c int; DROP TABLE x']).structure(op, null)).rejects.toEqual(
      internal,
    );
    await expect(
      dialect(Array.from({ length: 1001 }, () => 'DROP TABLE t')).structure(op, null),
    ).rejects.toEqual(internal);
    await expect(
      dialect([`COMMENT ON TABLE t IS '${'x'.repeat(1024 * 1024)}'`]).structure(op, null),
    ).rejects.toEqual(internal);
    await expect(dialect(['DROP TABLE t']).structure(op, null)).resolves.toMatchObject({
      statements: ['DROP TABLE t'],
    });
  });

  it('each builder call has a 10 s timeout', async () => {
    const driver = scriptedDriver();
    await driver.host.client();
    driver.on('dialect.select', () => new Promise(() => undefined));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const built = Promise.resolve(driver.descriptor().createDialect(null).select(select));
    built.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(BUILDER_TIMEOUT_MS + 1);
    await expect(built).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(driver.host.current!.closed).toBe(false);
  });

  it('asks the driver with the engine and the server, never a connection id', async () => {
    const driver = scriptedDriver();
    driver.on('dialect.count', () => ({ sql: 'SELECT COUNT(*) FROM "public"."t"' }));
    const server = { version: '1.0', versionNumber: 10000, flavor: null };
    await expect(
      driver
        .descriptor()
        .createDialect(server)
        .count({ ref: ref('t'), filters: null }),
    ).resolves.toBe('SELECT COUNT(*) FROM "public"."t"');
    expect(driver.received.find((m) => m.method === 'dialect.count')!.params).toMatchObject({
      engine: 'scripted',
      server,
    });
  });
});
