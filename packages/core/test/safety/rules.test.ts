import type {
  Classification,
  SafeModeLevel,
  SafetyOrigin,
  SafetyReason,
  StatementKind,
  StatementSummary,
} from '@suite/contracts';
import type { SqlDialect } from '@suite/driver-api';
import { STARTUP_SQL_MAX_STATEMENTS } from '@suite/sql-tools';
import { describe, expect, it } from 'vitest';

import { summarize } from '#core/runtime/safety';
import { applyFloor, decide, opensFilesError, requiresTypedName } from '#core/runtime/safety/rules';

// The gate's rules (spec 01 §4.5, acceptance criterion 2): level × origin × statement kind.

const LEVELS: SafeModeLevel[] = ['off', 'confirmDestructive', 'confirmWrites', 'confirmAll', 'readOnly'];
const ORIGINS: SafetyOrigin[] = [
  'editor',
  'grid',
  'structure',
  'import',
  'sqlFile',
  'restore',
  'app',
  'admin',
];

function statement(
  kind: StatementKind,
  reasons: SafetyReason[] = [],
  sql = `-- a ${kind} statement`,
): StatementSummary {
  const classification: Classification = {
    kind,
    destructive: reasons.some((r) => r !== 'unknownStatement'),
    reasons,
    returnsRows: kind === 'read',
  };
  return { index: 0, sql, start: 0, end: sql.length, classification };
}

const read = statement('read');
const write = statement('write');
const MIXES: Record<string, StatementSummary[]> = {
  read: [read],
  write: [write],
  ddl: [statement('ddl')],
  transaction: [statement('transaction')],
  session: [statement('session')],
  unknown: [statement('unknown', ['unknownStatement'])],
  destructiveWrite: [statement('write', ['missingWhere', 'deleteAll'])],
  destructiveDdl: [statement('ddl', ['drop'])],
  disablesReadOnly: [statement('session', ['disablesReadOnly'])],
  readThenDrop: [read, statement('ddl', ['drop'])],
  modifyingCte: [statement('write', [], 'WITH g AS (DELETE FROM t RETURNING *) SELECT * FROM g')],
};

const isRead = (mix: string): boolean => mix === 'read';
const isDestructive = (mix: string): boolean =>
  ['destructiveWrite', 'destructiveDdl', 'disablesReadOnly', 'readThenDrop', 'modifyingCte'].includes(mix);
const confirmAllOrigin = (origin: SafetyOrigin): boolean => origin === 'editor' || origin === 'sqlFile';

/** What spec 01 §4.5 says each combination does. */
function expected(level: SafeModeLevel, origin: SafetyOrigin, mix: string): 'allow' | 'confirm' | 'reject' {
  if (origin === 'app') return isRead(mix) ? 'allow' : 'reject';
  switch (level) {
    case 'off':
      return 'allow';
    case 'readOnly':
      return isRead(mix) ? 'allow' : 'reject';
    case 'confirmDestructive':
      return isDestructive(mix) ? 'confirm' : 'allow';
    case 'confirmWrites':
      return isRead(mix) ? 'allow' : 'confirm';
    case 'confirmAll':
      return confirmAllOrigin(origin) || !isRead(mix) ? 'confirm' : 'allow';
  }
}

function outcome(level: SafeModeLevel, origin: SafetyOrigin, statements: StatementSummary[]) {
  const decision = decide({ level, origin, statements, dialect: 'generic' });
  if (typeof decision === 'string') return decision;
  expect(decision.reject.code).toBe('READ_ONLY_VIOLATION');
  return 'reject';
}

describe('decide', () => {
  it('decides admin (kills, user changes; WP 4.1) as it decides structure, at every level', () => {
    for (const level of LEVELS)
      for (const [mix, statements] of Object.entries(MIXES))
        expect(outcome(level, 'admin', statements), `${level} ${mix}`).toBe(
          outcome(level, 'structure', statements),
        );
  });

  for (const level of LEVELS)
    for (const origin of ORIGINS)
      it(`${level} × ${origin}`, () => {
        const got = Object.fromEntries(
          Object.entries(MIXES).map(([mix, s]) => [mix, outcome(level, origin, s)]),
        );
        const want = Object.fromEntries(Object.keys(MIXES).map((mix) => [mix, expected(level, origin, mix)]));
        expect(got).toEqual(want);
      });

  it('never confirms for origin app, at any level', () => {
    for (const level of LEVELS)
      for (const statements of Object.values(MIXES))
        expect(outcome(level, 'app', statements)).not.toBe('confirm');
  });

  it('rejects a read classified as turning read-only off at level readOnly', () => {
    const sneaky = statement('read', ['disablesReadOnly']);
    expect(outcome('readOnly', 'editor', [sneaky])).toBe('reject');
  });

  it('allows an empty statement list', () => {
    for (const level of LEVELS)
      expect(decide({ level, origin: 'editor', statements: [], dialect: 'generic' })).toBe('allow');
  });

  it('explains a read-only violation', () => {
    const decision = decide({ level: 'readOnly', origin: 'editor', statements: [write], dialect: 'generic' });
    if (typeof decision === 'string') throw new Error(`expected a rejection, got ${decision}`);
    expect(decision.reject).toMatchObject({ code: 'READ_ONLY_VIOLATION', retryable: false });
    expect(decision.reject.hint).toBeTruthy();
  });
});

describe('decide for origin mcp (WP 5.18: an agent over the MCP bridge, which can ask nobody)', () => {
  const mcp = (level: SafeModeLevel, statements: StatementSummary[], mcpWrites?: boolean) =>
    decide({ level, origin: 'mcp', statements, dialect: 'generic', ...(mcpWrites ? { mcpWrites } : {}) });
  const reasonOf = (decision: ReturnType<typeof decide>) =>
    typeof decision === 'object'
      ? (decision.reject.data as { reason?: string } | undefined)?.reason
      : decision;

  it('mcp: reads are allowed at every level', () => {
    for (const level of LEVELS) expect(mcp(level, MIXES['read'] ?? []), level).toBe('allow');
  });

  it('mcp: a write is rejected without mcpWrites, and so are transaction and session statements', () => {
    for (const level of LEVELS)
      for (const [mix, statements] of Object.entries(MIXES)) {
        if (mix === 'read') continue;
        const decision = mcp(level, statements);
        expect(typeof decision, `${level} ${mix}`).toBe('object');
        expect(reasonOf(decision), `${level} ${mix}`).toBe(level === 'readOnly' ? undefined : 'writesOff');
      }
  });

  // DML the bridge would pass (review of #421: with mcpWrites the gate allows DML only, so the mixes need real SQL).
  const dml = [statement('write', [], 'UPDATE t SET a = 1 WHERE id = 1')];
  const deleteAll = [statement('write', ['missingWhere', 'deleteAll'], 'DELETE FROM t')];

  it('mcp: with mcpWrites a confirm decision is rejected, never asked', () => {
    for (const level of LEVELS)
      for (const [mix, statements] of Object.entries({ ...MIXES, dml, deleteAll }))
        expect(mcp(level, statements, true), `${level} ${mix}`).not.toBe('confirm');
    expect(reasonOf(mcp('confirmWrites', dml, true))).toBe('needsConfirmation');
    expect(reasonOf(mcp('confirmAll', dml, true))).toBe('needsConfirmation');
  });

  it('mcp: with mcpWrites at level off a destructive write is still rejected', () => {
    expect(mcp('off', dml, true)).toBe('allow');
    expect(mcp('confirmDestructive', dml, true)).toBe('allow');
    for (const level of ['off', 'confirmDestructive'] as const)
      expect(reasonOf(mcp(level, deleteAll, true)), level).toBe('needsConfirmation');
  });

  it('mcp: with mcpWrites anything but DML is kindNotAllowed, at every level that writes', () => {
    for (const mix of [
      'write',
      'ddl',
      'transaction',
      'session',
      'unknown',
      'destructiveDdl',
      'disablesReadOnly',
      'readThenDrop',
      'modifyingCte',
    ])
      for (const level of ['off', 'confirmDestructive', 'confirmWrites', 'confirmAll'] as const)
        expect(reasonOf(mcp(level, MIXES[mix] ?? [], true)), `${level} ${mix}`).toBe('kindNotAllowed');
  });

  it('mcp: level readOnly rejects writes even with mcpWrites', () => {
    const decision = mcp('readOnly', dml, true);
    if (typeof decision === 'string') throw new Error(`expected a rejection, got ${decision}`);
    expect(decision.reject).toMatchObject({
      code: 'READ_ONLY_VIOLATION',
      message: 'This connection is read-only',
    });
  });

  it('mcp: refusals say what to do in the app', () => {
    for (const decision of [
      mcp('off', MIXES['write'] ?? []),
      mcp('confirmWrites', dml, true),
      mcp('off', MIXES['ddl'] ?? [], true),
    ]) {
      if (typeof decision === 'string') throw new Error(`expected a rejection, got ${decision}`);
      expect(decision.reject).toMatchObject({ code: 'READ_ONLY_VIOLATION', retryable: false });
      expect(decision.reject.hint).toBeTruthy();
    }
  });
});

describe('decide for origin ai (WP 5.17: SQL the user accepted from the AI)', () => {
  const ai = (level: SafeModeLevel, statements: StatementSummary[]) => outcome(level, 'ai', statements);
  const notReads = Object.keys(MIXES).filter((mix) => !isRead(mix));
  /** What the gate makes of a read that calls pg_read_file (gate.test.ts): destructive with reachesOutside. */
  const outside = statement('read', ['reachesOutside']);
  const team = { projectName: 'shop', environmentKey: 'production' };

  it('ai: a write asks at every level, off included', () => {
    for (const level of LEVELS.filter((l) => l !== 'readOnly'))
      for (const mix of notReads) expect(ai(level, MIXES[mix] ?? []), `${level} ${mix}`).toBe('confirm');
  });

  it('ai: readOnly rejects writes', () => {
    for (const mix of notReads) expect(ai('readOnly', MIXES[mix] ?? []), mix).toBe('reject');
  });

  it('ai: reads follow the editor rule', () => {
    for (const level of LEVELS) expect(ai(level, [read]), level).toBe(outcome(level, 'editor', [read]));
    expect(ai('confirmAll', [read])).toBe('confirm');
    expect(ai('off', [])).toBe('allow');
  });

  it('ai: a destructive read asks at every level, readOnly included', () => {
    for (const level of LEVELS) expect(ai(level, [outside]), level).toBe('confirm');
  });

  it('ai: a destructive statement on production needs the typed name', () => {
    expect(requiresTypedName('production', [outside], true)).toBe(true);
    expect(requiresTypedName('production', [statement('ddl', ['drop'])], true)).toBe(true);
  });

  it('ai: team floors still tighten', () => {
    const blocked = applyFloor({
      decision: 'confirm',
      origin: 'ai',
      statements: [write],
      floor: { write: 'block' },
      team,
    });
    expect(blocked.decision).toMatchObject({ reject: { code: 'READ_ONLY_VIOLATION' } });
    expect(
      applyFloor({ decision: 'confirm', origin: 'ai', statements: [write], floor: { write: 'typed' }, team }),
    ).toMatchObject({ decision: 'confirm', typed: true });
  });
});

describe('decide for origin mcp with mcpWrites: DML only (review of #421)', () => {
  const decideMcp = (sql: string, dialect: SqlDialect, level: SafeModeLevel = 'off') =>
    decide({ level, origin: 'mcp', statements: summarize(sql, dialect), dialect, mcpWrites: true });
  const reasonOf = (decision: ReturnType<typeof decide>) =>
    typeof decision === 'object'
      ? (decision.reject.data as { reason?: string } | undefined)?.reason
      : decision;

  // The brief's payloads: each reaches files, programs, other servers or the catalog, and none is DML.
  const REFUSED: [SqlDialect, string][] = [
    ['postgres', "COPY t TO PROGRAM 'id'"],
    ['postgres', "COPY t FROM '/etc/passwd'"],
    ['mysql', "SELECT * FROM t INTO OUTFILE '/tmp/x'"],
    ['mysql', "SELECT * FROM t INTO DUMPFILE '/tmp/x'"],
    ['mysql', "LOAD DATA LOCAL INFILE '/etc/passwd' INTO TABLE t"],
    ['postgres', 'CREATE EXTENSION dblink'],
    ['postgres', "CREATE FUNCTION f() RETURNS int AS 'x' LANGUAGE c"],
    ['postgres', 'CREATE SERVER s FOREIGN DATA WRAPPER postgres_fdw'],
    ['postgres', "CREATE SUBSCRIPTION s CONNECTION 'host=x' PUBLICATION p"],
    ['mysql', "CREATE TABLE t (a int) ENGINE=FEDERATED CONNECTION='mysql://u@h/d/t'"],
    ['postgres', 'GRANT SELECT ON t TO public'],
    ['postgres', 'BEGIN'],
    ['postgres', "SELECT dblink_exec('dbname=x', 'DROP TABLE t')"],
    ['postgres', 'WITH g AS (DELETE FROM t RETURNING *) SELECT * FROM g'],
    ['mysql', "INSERT INTO t SELECT * FROM u INTO OUTFILE '/tmp/x'"],
    ['mysql', '/*!50000 COPY */ INSERT INTO t VALUES (1)'],
    ['postgres', 'CALL p()'],
    ['postgres', 'DO $$ BEGIN END $$'],
  ];

  it.each(REFUSED)('%s: %s is kindNotAllowed, even at off', (dialect, sql) => {
    for (const level of ['off', 'confirmDestructive', 'confirmWrites'] as const)
      expect(reasonOf(decideMcp(sql, dialect, level)), level).toBe('kindNotAllowed');
  });

  it.each([
    ['postgres', 'INSERT INTO t VALUES (1)'],
    ['postgres', 'UPDATE t SET a = 1 WHERE id = 1'],
    ['postgres', 'DELETE FROM t WHERE id = 1'],
    ['postgres', 'MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN UPDATE SET a = 1'],
    ['mysql', "UPDATE t SET note = 'copy load outfile' WHERE id = 1"],
  ] as [SqlDialect, string][])('%s: %s runs at off', (dialect, sql) => {
    expect(decideMcp(sql, dialect)).toBe('allow');
  });

  it('a WITH around DML is DML, and still counts as destructive, so it is never confirmed', () => {
    expect(reasonOf(decideMcp('WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x', 'postgres'))).toBe(
      'needsConfirmation',
    );
    expect(
      reasonOf(
        decideMcp(
          'WITH RECURSIVE x (n) AS (SELECT 1), y AS NOT MATERIALIZED (SELECT 2) DELETE FROM t WHERE false',
          'postgres',
        ),
      ),
    ).toBe('needsConfirmation');
  });

  it('a DELETE without WHERE is refused, and without mcpWrites a write is writesOff', () => {
    expect(reasonOf(decideMcp('DELETE FROM t', 'postgres'))).toBe('needsConfirmation');
    // Hunt 8 F6: REPLACE deletes the row it conflicts with, and what cascades from it, so it is destructive too.
    expect(reasonOf(decideMcp('REPLACE INTO t VALUES (1)', 'mysql'))).toBe('needsConfirmation');
    expect(
      reasonOf(
        decide({
          level: 'off',
          origin: 'mcp',
          statements: summarize("COPY t TO PROGRAM 'id'", 'postgres'),
          dialect: 'postgres',
        }),
      ),
    ).toBe('writesOff');
  });
});

describe('decide on SQLite statements that open or write files', () => {
  // ROB-124: ATTACH opens or creates any file and VACUUM INTO writes one, past the files the user chose.
  const MESSAGE =
    "SQLite ATTACH and VACUUM INTO aren't allowed: they open or write files outside the connection.";
  const REFUSED = [
    "ATTACH 'x' AS y",
    "ATTACH DATABASE 'x' AS y",
    "attach database 'x' as y",
    "/* first */ ATTACH 'x' AS y",
    "ATTACH /* between */ DATABASE 'x' AS y",
    "SELECT 1; ATTACH 'x' AS y",
    "ATTACH 'a' || 'b' AS y",
    "VACUUM INTO 'x'",
    "VACUUM main INTO 'x'",
  ];
  const decideOn = (
    level: SafeModeLevel,
    origin: SafetyOrigin,
    sql: string,
    dialect: SqlDialect = 'sqlite',
  ) => decide({ level, origin, statements: summarize(sql, dialect), dialect });

  it('refuses them at every level, from every origin', () => {
    for (const level of LEVELS)
      for (const origin of [...ORIGINS, 'startup'] satisfies SafetyOrigin[])
        for (const sql of REFUSED) {
          const decision = decideOn(level, origin, sql);
          if (typeof decision === 'string')
            throw new Error(`${level} ${origin} ${sql}: expected a rejection, got ${decision}`);
          expect(decision.reject).toMatchObject({ code: 'UNSUPPORTED', message: MESSAGE, retryable: false });
        }
  });

  it('leaves plain VACUUM and DETACH to the level, and VACUUM on other engines', () => {
    expect(decideOn('off', 'editor', 'VACUUM')).toBe('allow');
    expect(decideOn('confirmWrites', 'editor', 'VACUUM main')).toBe('confirm');
    expect(decideOn('off', 'editor', 'DETACH DATABASE y')).toBe('allow');
    expect(decideOn('confirmWrites', 'editor', 'DETACH y')).toBe('confirm');
    expect(decideOn('off', 'editor', 'VACUUM t', 'postgres')).toBe('allow');
    expect(decideOn('confirmWrites', 'editor', 'VACUUM t', 'postgres')).toBe('confirm');
  });
});

describe('decide on DuckDB statements that reach files or extensions (WP 5.4)', () => {
  const MESSAGE =
    "DuckDB ATTACH, COPY, EXPORT, IMPORT, INSTALL and LOAD aren't allowed: they reach files or extensions outside the connection.";
  const HINT = 'Open the other file as its own connection, or use Import and Export.';
  const REFUSED = [
    "COPY t TO '/tmp/x.csv'",
    "COPY t FROM '/tmp/x.csv'",
    "EXPORT DATABASE '/tmp/x'",
    "SELECT 1; IMPORT DATABASE '/tmp/x'",
    'INSTALL httpfs',
    'LOAD httpfs',
    "ATTACH 'other.duckdb' AS o",
    // DuckDB's EXPLAIN ANALYZE runs the statement.
    "EXPLAIN ANALYZE COPY t TO '/tmp/x.csv'",
  ];

  it('refuses them at every level, from every origin', () => {
    for (const level of LEVELS)
      for (const origin of [...ORIGINS, 'startup'] satisfies SafetyOrigin[])
        for (const sql of REFUSED) {
          const decision = decide({ level, origin, statements: summarize(sql, 'duckdb'), dialect: 'duckdb' });
          if (typeof decision === 'string')
            throw new Error(`${level} ${origin} ${sql}: expected a rejection, got ${decision}`);
          expect(decision.reject).toMatchObject({ code: 'UNSUPPORTED', message: MESSAGE, hint: HINT });
        }
  });

  it("keeps SQLite's own message for SQLite", () => {
    const decision = decide({
      level: 'off',
      origin: 'editor',
      statements: summarize("ATTACH 'x' AS y", 'sqlite'),
      dialect: 'sqlite',
    });
    if (typeof decision === 'string') throw new Error(`expected a rejection, got ${decision}`);
    expect(decision.reject.message).toBe(
      "SQLite ATTACH and VACUUM INTO aren't allowed: they open or write files outside the connection.",
    );
  });

  it('names the line for SQL files', () => {
    expect(opensFilesError('duckdb', 'Line 3: ').message).toBe(`Line 3: ${MESSAGE}`);
  });

  it('leaves reads of other files to the engine, which refuses them', () => {
    expect(
      decide({
        level: 'off',
        origin: 'editor',
        statements: summarize("SELECT * FROM read_csv('/etc/hosts')", 'duckdb'),
        dialect: 'duckdb',
      }),
    ).toBe('allow');
  });
});

describe('decide for origin startup', () => {
  const startup = (level: SafeModeLevel, sql: string, dialect: SqlDialect = 'postgres') =>
    decide({ level, origin: 'startup', statements: summarize(sql, dialect), dialect });

  it('allows a session setting at every level, never confirming', () => {
    for (const level of LEVELS) expect(startup(level, 'SET search_path = app')).toBe('allow');
  });

  it('allows several settings and a read', () => {
    for (const level of LEVELS)
      expect(startup(level, "SET search_path = app; SET TIME ZONE 'UTC'; SELECT 1")).toBe('allow');
  });

  it('rejects writes, server-wide settings, RESET ALL, executable comments and backslashes at every level', () => {
    const cases: [string, SqlDialect][] = [
      ['INSERT INTO t VALUES (1)', 'postgres'],
      ['SET GLOBAL x = 1', 'mysql'],
      ['RESET ALL', 'postgres'],
      ['SET search_path = app; DROP TABLE t', 'postgres'],
      // Executable comments: the server runs or skips their content by its version (security review H1).
      ['/*M!999999 SELECT 1 */ SET STATEMENT max_statement_time=1 FOR DELETE FROM t', 'mariadb'],
      ['/*!99999 SELECT 1 */ SET GLOBAL max_connections=1', 'mysql'],
      ['/*!99999 SELECT 1 */ SET autocommit=0', 'mysql'],
      ['/*!99999 SELECT 1 */ USE other', 'mysql'],
      ['/*M!999999 SELECT 1 */ SET STATEMENT `tx_read_only`=0 FOR DELETE FROM t', 'mariadb'],
      // A backslash: the server's settings decide whether it escapes a quote (security review round 1, F1).
      ["SET @x = '\\', GLOBAL max_connections = 1 -- '", 'mysql'],
    ];
    for (const level of LEVELS)
      for (const [sql, dialect] of cases) {
        const decision = startup(level, sql, dialect);
        if (typeof decision === 'string')
          throw new Error(`${level} ${sql}: expected a rejection, got ${decision}`);
        expect(decision.reject).toMatchObject({
          code: 'READ_ONLY_VIOLATION',
          message: 'Startup SQL may only change session settings or read',
        });
        expect(decision.reject.hint).toBeTruthy();
      }
  });

  it('rejects more than the allowed number of statements', () => {
    const many = Array.from({ length: STARTUP_SQL_MAX_STATEMENTS + 1 }, () => 'SELECT 1').join(';');
    expect(typeof startup('off', many)).toBe('object');
  });

  it('counts the statements inside a T-SQL batch, not the batches (review of #431)', () => {
    const settings = (count: number) => 'SET NOCOUNT ON\n'.repeat(count);
    expect(startup('off', settings(STARTUP_SQL_MAX_STATEMENTS), 'sqlserver')).toBe('allow');
    expect(typeof startup('off', settings(STARTUP_SQL_MAX_STATEMENTS + 1), 'sqlserver')).toBe('object');
    expect(
      typeof startup('off', `${settings(STARTUP_SQL_MAX_STATEMENTS)}GO\nSET NOCOUNT ON`, 'sqlserver'),
    ).toBe('object');
  });

  it('is left as it is by a team floor', () => {
    const statements = summarize('SET search_path = app', 'postgres');
    for (const write of ['confirm', 'block', 'typed'] as const) {
      const floored = applyFloor({
        decision: 'allow',
        origin: 'startup',
        statements,
        floor: { write, destructive: write },
        team: { projectName: 'shop', environmentKey: 'production' },
      });
      expect(floored).toEqual({ decision: 'allow', rung: null, typed: false, raised: false });
    }
  });
});

describe('admin under a team floor (WP 4.1)', () => {
  it('is floored exactly as structure is, raising an allowed kill to a confirmation', () => {
    const statements = summarize('SELECT pg_terminate_backend(4101)', 'postgres');
    const team = { projectName: 'shop', environmentKey: 'production' };
    for (const decision of ['allow', 'confirm'] as const)
      for (const write of ['allow', 'confirm', 'typed', 'block'] as const) {
        const input = { decision, statements, floor: { write, destructive: write }, team };
        expect(applyFloor({ ...input, origin: 'admin' }), `${decision} ${write}`).toEqual(
          applyFloor({ ...input, origin: 'structure' }),
        );
      }
    const floor = { write: 'confirm', destructive: 'confirm' } as const;
    expect(applyFloor({ decision: 'allow', origin: 'admin', statements, floor, team })).toMatchObject({
      decision: 'confirm',
      raised: true,
    });
  });
});

describe('requiresTypedName', () => {
  const destructive = [statement('ddl', ['drop'])];
  it('is true only for production, a destructive statement and the setting on', () => {
    expect(requiresTypedName('production', destructive, true)).toBe(true);
    expect(requiresTypedName('production', destructive, false)).toBe(false);
    expect(requiresTypedName('production', [write], true)).toBe(false);
    for (const env of ['local', 'development', 'testing', 'staging'] as const)
      expect(requiresTypedName(env, destructive, true)).toBe(false);
  });
});
