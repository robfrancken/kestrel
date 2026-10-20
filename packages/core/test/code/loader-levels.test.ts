import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  fixtureCopy,
  hasPhp,
  LARAVEL_FIXTURE,
  NO_PHP_NOTICE,
  ofType,
  removeFixtureCopies,
  runScript,
  statuses,
  stdout,
  userCount,
  type RunOptions,
  type ScriptRun,
} from './php';

// Query-lens design §5.1–§5.3 and §5.12 "Loader": Read-only, Dry run and the guards that keep a protected run inside
// its transaction, on the SQLite fixtures. Tests whose runs would commit if a guard failed use a fixture copy.

const phpPresent = hasPhp();
if (!phpPresent) console.warn(`loader-levels.test.ts: ${NO_PHP_NOTICE}, so these tests are skipped`);

/** Events other than output and query, for checking their order. */
const outline = (run: ScriptRun) =>
  run.events
    .filter((event) => event.type === 'status' || event.type === 'exception' || event.type === 'result')
    .map((event) =>
      event.type === 'status'
        ? event.detail === undefined || event.code === 'started'
          ? event.code
          : `${event.code}:${event.detail}`
        : event.type === 'exception'
          ? `exception:${event.class}`
          : 'result',
    );

const PROTECTION = 'SuiteCode\\ProtectionException';

/** Statement::blocked for each case's SQL and driver, next to the expected detail. */
async function blocked(
  cases: Array<[string, string, string | null]>,
): Promise<{ actual: unknown; expected: unknown }> {
  const input = Buffer.from(JSON.stringify(cases)).toString('base64');
  const run = await runScript(
    `echo json_encode(array_map(fn ($s) => \\SuiteCode\\Statement::blocked($s[0], $s[1]), json_decode(base64_decode('${input}'), true)));`,
  );
  return { actual: JSON.parse(stdout(run)), expected: cases.map((c) => c[2]) };
}
const PLAIN = join(LARAVEL_FIXTURE, '..', 'plain');

it.runIf(!phpPresent)('the loader levels (skipped: no php)', (ctx) => ctx.skip(NO_PHP_NOTICE));

describe.skipIf(!phpPresent)('the loader levels', () => {
  afterAll(removeFixtureCopies);

  const app = (extra: RunOptions = {}): RunOptions => ({ root: LARAVEL_FIXTURE, ...extra });

  describe('Read-only', () => {
    it('lets SQLite read and refuses a write with query_only, readOnlyBlocked just before the exception', async () => {
      const run = await runScript(
        "$before = User::count();\nUser::create(['name' => 'Eve', 'email' => 'eve@example.test']);",
        app({ level: 'readOnly' }),
      );
      expect(outline(run)).toEqual([
        'started',
        'readOnlyBlocked:sqlite',
        'exception:Illuminate\\Database\\QueryException',
        'rolledBack',
        'complete',
      ]);
      expect(ofType(run, 'query')[0]?.sql).toContain('count(*)');
      expect(ofType(run, 'writes')).toEqual([]);
    });

    it('fails closed on plain PHP: readOnlyUnavailable, and the code never runs', async () => {
      const run = await runScript("echo 'ran';\nreturn 1;", { root: PLAIN, level: 'readOnly' });
      expect(statuses(run)).toEqual(['started', 'readOnlyUnavailable']);
      expect(stdout(run)).toBe('');
      expect(ofType(run, 'result')).toEqual([]);
    });

    it('fails closed without autoload too', async () => {
      const run = await runScript("echo 'ran';", { level: 'readOnly' });
      expect(statuses(run)).toEqual(['started', 'readOnlyUnavailable']);
      expect(stdout(run)).toBe('');
    });
  });

  describe('Dry run guards', () => {
    it.each([
      ["DB::statement('COMMIT');", 'COMMIT'],
      ["DB::statement('begin');", 'BEGIN'],
      ["DB::unprepared('/* a comment */ END TRANSACTION');", 'END TRANSACTION'],
      ["DB::statement('PRAGMA query_only = OFF');", 'PRAGMA QUERY_ONLY'],
      ["DB::statement('ROLLBACK');", 'ROLLBACK'],
    ])('refuses %s before it runs (statementBlocked %s)', async (code, detail) => {
      const root = await fixtureCopy();
      const run = await runScript(`User::where('id', 3)->delete();\n${code}`, { root, level: 'dryRun' });
      expect(outline(run)).toEqual([
        'started',
        `statementBlocked:${detail}`,
        `exception:${PROTECTION}`,
        'rolledBack',
        'complete',
      ]);
      expect(ofType(run, 'exception')[0]?.line).toBe(2);
      expect(await userCount(root)).toEqual({ type: 'int', value: '3' });
    });

    it('allows a savepoint rollback', async () => {
      const run = await runScript(
        "DB::beginTransaction();\nUser::where('id', 3)->delete();\nDB::rollBack();\nreturn User::count();",
        app({ level: 'dryRun' }),
      );
      expect(outline(run)).toEqual(['started', 'result', 'rolledBack', 'complete']);
      expect(ofType(run, 'result')[0]?.node).toEqual({ type: 'int', value: '3' });
    });

    it('refuses an unbalanced DB::commit(): it throws and nothing commits', async () => {
      const root = await fixtureCopy();
      const run = await runScript("User::where('id', 3)->delete();\nDB::commit();", {
        root,
        level: 'dryRun',
      });
      expect(outline(run)).toEqual([
        'started',
        'statementBlocked:COMMIT',
        `exception:${PROTECTION}`,
        'rolledBack',
        'complete',
      ]);
      expect(await userCount(root)).toEqual({ type: 'int', value: '3' });
    });

    it('stops at an unbalanced DB::rollBack(): protectionLost, the next write never runs, no rolledBack', async () => {
      const root = await fixtureCopy();
      const run = await runScript("DB::rollBack();\nUser::where('id', 3)->delete();", {
        root,
        level: 'dryRun',
      });
      expect(outline(run)).toEqual([
        'started',
        'protectionLost:sqlite',
        `exception:${PROTECTION}`,
        'complete',
      ]);
      expect(ofType(run, 'exception')[0]?.line).toBe(1);
      expect(await userCount(root)).toEqual({ type: 'int', value: '3' });
    });

    it('keeps the connection unusable when the code catches the protection exception', async () => {
      const root = await fixtureCopy();
      const run = await runScript(
        "try { DB::rollBack(); } catch (\\Throwable) {}\nUser::where('id', 3)->delete();",
        { root, level: 'dryRun' },
      );
      expect(statuses(run)).toEqual(['started', 'protectionLost', 'complete']);
      expect(ofType(run, 'exception')[0]).toMatchObject({ class: PROTECTION, line: 2 });
      expect(await userCount(root)).toEqual({ type: 'int', value: '3' });
    });

    it('reports protectionLost, never rolledBack, after a raw PDO COMMIT', async () => {
      const root = await fixtureCopy();
      const run = await runScript("DB::getPdo()->exec('COMMIT');\nreturn 1;", { root, level: 'dryRun' });
      expect(statuses(run)).toContain('protectionLost');
      expect(statuses(run)).not.toContain('rolledBack');
    });

    it('runs a balanced DB::transaction() in a Dry run and rolls it back', async () => {
      const run = await runScript(
        "DB::transaction(fn () => User::where('id', 3)->delete());\nreturn User::count();",
        app({ level: 'dryRun' }),
      );
      expect(outline(run)).toEqual(['started', 'result', 'rolledBack', 'complete']);
      expect(ofType(run, 'result')[0]?.node).toEqual({ type: 'int', value: '2' });
      expect(await userCount(LARAVEL_FIXTURE)).toEqual({ type: 'int', value: '3' });
    });

    it('guards a connection opened during the run', async () => {
      const root = await fixtureCopy();
      const run = await runScript("DB::connection('second')->statement('COMMIT');", {
        root,
        level: 'dryRun',
      });
      expect(statuses(run)).toEqual(['started', 'statementBlocked', 'rolledBack', 'complete']);
    });

    it('fails closed without the database layer: rollbackUnavailable, and the code never runs', async () => {
      for (const root of [PLAIN, null]) {
        const run = await runScript("echo 'ran';\nreturn 1;", { root, level: 'dryRun' });
        expect(statuses(run)).toEqual(['started', 'rollbackUnavailable']);
        expect(stdout(run)).toBe('');
        expect(ofType(run, 'result')).toEqual([]);
      }
    });

    it('runs plain PHP without a rollback only when the core makes rollback optional', async () => {
      const run = await runScript("echo 'ran';", { root: PLAIN, level: 'dryRun', rollbackOptional: true });
      expect(statuses(run)).toEqual(['started', 'rollbackUnavailable', 'complete']);
      expect(stdout(run)).toBe('ran');
    });
  });

  it('checks every statement of a SQL text, in each lexer reading, and refuses executable comments', async () => {
    const cases: Array<[string, string, string | null]> = [
      ['UPDATE orders SET paid = 1; COMMIT;', 'mysql', 'COMMIT'],
      ["update users set name = ';'; commit", 'pgsql', 'COMMIT'],
      ['UPDATE a SET b = 1; CREATE TABLE c (d int)', 'mariadb', 'CREATE TABLE'],
      ['INSERT INTO t VALUES (1);', 'sqlite', null],
      [`SELECT 'a;b'; SELECT "c;d"`, 'sqlite', null],
      ['SELECT $x$;COMMIT;$x$', 'pgsql', null],
      // NO_BACKSLASH_ESCAPES ends the string at \' and runs the COMMIT.
      ["SELECT 'a\\'; COMMIT; -- '", 'mysql', 'COMMIT'],
      // An E'' string (or standard_conforming_strings off) keeps the string going past \'.
      ["SELECT E'a\\''; COMMIT; SELECT 'b'", 'pgsql', 'COMMIT'],
      // MySQL's -- starts a comment only before whitespace; Postgres nests block comments.
      ['SELECT 1 --1; COMMIT', 'mysql', 'COMMIT'],
      ['SELECT 1 -- 1; COMMIT', 'mysql', null],
      ['/* a /* b */ ; */ COMMIT', 'pgsql', 'COMMIT'],
      // The server runs or skips an executable comment's content by its version.
      ['/*!40101 SET NAMES utf8mb4 */', 'mysql', '/*!'],
      ['SELECT /*M!100100 1, */ 2', 'mysql', '/*!'],
      ['select /*m!100100 1, */ 2', 'mariadb', '/*!'],
      ['UPDATE t SET a = 1; /*!50000 SELECT 1 */', 'mysql', '/*!'],
      ["SELECT '/*!'", 'mysql', null],
      ['SELECT /*+ BKA(t) */ * FROM t', 'mysql', null],
      ['/*!40101 SET NAMES utf8mb4 */', 'pgsql', null],
    ];
    const { actual, expected } = await blocked(cases);
    expect(actual).toEqual(expected);
  });

  it('refuses statements on MySQL and MariaDB that can commit or run anything: CALL, PREPARE, EXECUTE', async () => {
    const { actual, expected } = await blocked([
      ['CALL archive_orders()', 'mysql', 'CALL'],
      ["PREPARE s FROM 'COMMIT'", 'mariadb', 'PREPARE'],
      ['EXECUTE s', 'mysql', 'EXECUTE'],
      ["EXECUTE IMMEDIATE 'COMMIT'", 'mariadb', 'EXECUTE'],
      ["SET PASSWORD = 'x'", 'mysql', 'SET PASSWORD'],
      ["SET PASSWORD FOR 'app'@'%' = 'x'", 'mariadb', 'SET PASSWORD'],
      ['SET DEFAULT ROLE ALL TO app', 'mysql', 'SET DEFAULT ROLE'],
      ['CALL archive_orders()', 'pgsql', null],
      ['SET ROLE reporting', 'mysql', null],
    ]);
    expect(actual).toEqual(expected);
  });

  it('refuses two-phase commit on Postgres, which would detach the run’s transaction, and allows PREPARE … AS', async () => {
    const { actual, expected } = await blocked([
      ["PREPARE TRANSACTION 'g'", 'pgsql', 'PREPARE TRANSACTION'],
      ["prepare /* x */ transaction 'g'", 'pgsql', 'PREPARE TRANSACTION'],
      ["SELECT 1; PREPARE TRANSACTION 'g'", 'pgsql', 'PREPARE TRANSACTION'],
      ["COMMIT PREPARED 'g'", 'pgsql', 'COMMIT'],
      ["ROLLBACK PREPARED 'g'", 'pgsql', 'ROLLBACK'],
      ['PREPARE q AS SELECT 1', 'pgsql', null],
      ['PREPARE q (int) AS SELECT $1', 'pgsql', null],
      ["PREPARE s FROM 'SELECT 1'", 'mysql', 'PREPARE'],
    ]);
    expect(actual).toEqual(expected);
  });

  it('reads quoted names like words, and refuses resetting the read-only settings on Postgres', async () => {
    const { actual, expected } = await blocked([
      ['SET "transaction_read_only" = off', 'pgsql', 'SET TRANSACTION_READ_ONLY'],
      [
        'SET SESSION "default_transaction_read_only" TO off',
        'pgsql',
        'SET SESSION DEFAULT_TRANSACTION_READ_ONLY',
      ],
      ['SET @@session.`autocommit` = 1', 'mysql', 'SET AUTOCOMMIT'],
      ['PRAGMA "query_only" = 0', 'sqlite', 'PRAGMA QUERY_ONLY'],
      ['RESET transaction_read_only', 'pgsql', 'RESET TRANSACTION_READ_ONLY'],
      ['RESET ALL', 'pgsql', 'RESET ALL'],
      ['SET "search_path" = "transaction_read_only"', 'pgsql', null],
      ['RESET search_path', 'pgsql', null],
    ]);
    expect(actual).toEqual(expected);
  });

  it('splits SQL the way each server does: comment ends, dollar-quote tags and SQLite bracket names', async () => {
    const { actual, expected } = await blocked([
      // Postgres ends a -- comment at a carriage return too; MySQL and SQLite only at a line feed.
      ['--\rCOMMIT', 'pgsql', 'COMMIT'],
      ['SELECT 1 --\r; COMMIT', 'pgsql', 'COMMIT'],
      ['SELECT 1 --\r; COMMIT', 'mysql', null],
      ['SELECT 1 --\r; COMMIT', 'sqlite', null],
      // MySQL and MariaDB start a -- comment before any control character, DEL included.
      ['--\x7f\nCOMMIT', 'mysql', 'COMMIT'],
      ['--\x7f\nCOMMIT', 'mariadb', 'COMMIT'],
      // Postgres dollar-quote tags may hold bytes past ASCII.
      ["SELECT $é$'$é$; COMMIT; -- '", 'pgsql', 'COMMIT'],
      ['SELECT $é$;COMMIT;$é$', 'pgsql', null],
      // SQLite reads [...] as a name, up to the first ].
      ["SELECT [a'b]; COMMIT; -- '", 'sqlite', 'COMMIT'],
      ['SELECT [a;b] FROM t', 'sqlite', null],
    ]);
    expect(actual).toEqual(expected);
  });

  it('refuses compound statements on MySQL and MariaDB, whose bodies the guard would read as separate statements', async () => {
    const { actual, expected } = await blocked([
      ['REPEAT COMMIT; UNTIL 1 END REPEAT', 'mariadb', 'REPEAT'],
      // A labelled one is refused at the piece that ends it.
      ['l2: REPEAT COMMIT; UNTIL 1 END REPEAT l2', 'mariadb', 'UNTIL'],
      ['l1: LOOP COMMIT; LEAVE l1; END LOOP', 'mariadb', 'END'],
      ['WHILE 1 DO COMMIT; END WHILE', 'mariadb', 'WHILE'],
      ['IF 1 THEN COMMIT; END IF', 'mysql', 'IF'],
      ['CASE WHEN 1 THEN COMMIT; END CASE', 'mariadb', 'CASE'],
      ['FOR i IN 1..2 DO COMMIT; END FOR', 'mariadb', 'FOR'],
      ['BEGIN NOT ATOMIC COMMIT; END', 'mariadb', 'BEGIN'],
      ['SELECT IF(1, 2, 3)', 'mysql', null],
      ['SELECT CASE WHEN 1 THEN 2 END', 'mariadb', null],
      // A named placeholder after the first keyword isn't a label.
      ['SELECT :begin', 'mysql', null],
    ]);
    expect(actual).toEqual(expected);
  });

  it("fails closed: refuses a statement that doesn't start with a word, and allows empty ones", async () => {
    const { actual, expected } = await blocked([
      ['@x', 'mysql', '?'],
      ["'COMMIT'", 'pgsql', '?'],
      ['- 1', 'sqlite', '?'],
      ['SELECT 1; {COMMIT}', 'mariadb', '?'],
      ['(SELECT 1)', 'mysql', null],
      ['SELECT 1;;', 'pgsql', null],
      ['/* only a comment */', 'sqlite', null],
    ]);
    expect(actual).toEqual(expected);
  });

  it('reads Postgres U&"…" names like quoted names, with their Unicode escapes', async () => {
    const { actual, expected } = await blocked([
      ['SET U&"transaction_read_only" = off', 'pgsql', 'SET TRANSACTION_READ_ONLY'],
      ['SET u&"transaction\\005fread_only" TO off', 'pgsql', 'SET TRANSACTION_READ_ONLY'],
      [
        'SET SESSION U&"default_transaction\\+00005Fread_only" = off',
        'pgsql',
        'SET SESSION DEFAULT_TRANSACTION_READ_ONLY',
      ],
      [`SET U&"transaction!005fread_only" /* c */ UESCAPE '!' = off`, 'pgsql', 'SET TRANSACTION_READ_ONLY'],
      ['RESET U&"transaction_read_only"', 'pgsql', 'RESET TRANSACTION_READ_ONLY'],
      ['SET U&"search_path" = public', 'pgsql', null],
      ['SET U&"a\\\\b" = 1', 'pgsql', null],
    ]);
    expect(actual).toEqual(expected);
  });

  it('refuses a COMMIT after another statement in one SQL text, so nothing commits', async () => {
    const root = await fixtureCopy();
    const run = await runScript('DB::unprepared("DELETE FROM users WHERE id = 3; COMMIT;");', {
      root,
      level: 'dryRun',
    });
    expect(outline(run)).toEqual([
      'started',
      'statementBlocked:COMMIT',
      `exception:${PROTECTION}`,
      'rolledBack',
      'complete',
    ]);
    expect(await userCount(root)).toEqual({ type: 'int', value: '3' });
  });

  it('reads the leading keywords of statements a protected run refuses', async () => {
    const run = await runScript(
      [
        'echo json_encode(array_map(fn ($s) => \\SuiteCode\\Statement::blocked($s[0], $s[1]), [',
        "  ['CREATE TABLE t (a int)', 'mysql'],",
        "  ['create table t (a int)', 'sqlite'],",
        "  ['CREATE TEMPORARY TABLE t (a int)', 'mariadb'],",
        `  ["  -- note\\n truncate table t", 'mariadb'],`,
        "  ['LOCK TABLES t WRITE', 'mysql'],",
        "  ['SET autocommit = 1', 'mysql'],",
        "  ['SET @@session.autocommit = 1', 'mysql'],",
        "  ['SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE', 'pgsql'],",
        "  ['set transaction read write', 'pgsql'],",
        "  ['START TRANSACTION', 'pgsql'],",
        "  ['ROLLBACK TO SAVEPOINT trans2', 'sqlite'],",
        "  ['rollback work', 'pgsql'],",
        "  ['PRAGMA main.query_only = 0', 'sqlite'],",
        "  ['ANALYZE TABLE t', 'mysql'],",
        "  ['select * from t', 'mysql'],",
        "  ['insert into t values (1)', 'pgsql'],",
        "  ['SET NAMES utf8mb4', 'mysql'],",
        ']));',
      ].join('\n'),
    );
    expect(JSON.parse(stdout(run))).toEqual([
      'CREATE TABLE',
      null,
      null,
      'TRUNCATE TABLE',
      'LOCK TABLES',
      'SET AUTOCOMMIT',
      'SET AUTOCOMMIT',
      'SET SESSION CHARACTERISTICS',
      'SET TRANSACTION',
      'START TRANSACTION',
      null,
      'ROLLBACK WORK',
      'PRAGMA QUERY_ONLY',
      'ANALYZE TABLE',
      null,
      null,
      null,
    ]);
  });

  // §5.3: "A loader test pins down pdo_sqlite's behaviour". Found: PHP 8.3 keeps reporting the transaction after a raw
  // COMMIT (so the loader asks SQLite itself at the end of a run); PHP 8.5 reports the real state.
  it("pdo_sqlite's inTransaction() misses a raw COMMIT on PHP 8.3 and sees it on PHP 8.5", async () => {
    const run = await runScript(
      "$pdo = new PDO('sqlite::memory:');\n$pdo->beginTransaction();\n$pdo->exec('COMMIT');\necho json_encode([PHP_VERSION_ID, $pdo->inTransaction()]);",
    );
    const [version, inTransaction] = JSON.parse(stdout(run)) as [number, boolean];
    if (version < 80400) expect(inTransaction).toBe(true);
    if (version >= 80500) expect(inTransaction).toBe(false);
  });
});
