import { afterAll, describe, expect, it } from 'vitest';

import type { CodeRunEvent, CodeWrite } from '@suite/contracts';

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
  type EventOf,
  type RunOptions,
  type ScriptRun,
} from './php';

// Query-lens design §5.4, §5.5 and §5.12 "Loader": affected rows, the writes summary and Apply, on the SQLite
// fixtures. Runs that commit (or would, if a check failed) use a fixture copy.

const phpPresent = hasPhp();
if (!phpPresent) console.warn(`loader-writes.test.ts: ${NO_PHP_NOTICE}, so these tests are skipped`);

type Event<T extends CodeRunEvent['type']> = EventOf<T>;
/** The run's single writes event. */
function writesOf(run: ScriptRun): CodeWrite[] {
  const events = ofType(run, 'writes');
  expect(events, JSON.stringify(run.events)).toHaveLength(1);
  return (events[0] as Event<'writes'>).items;
}

const write = (
  operation: CodeWrite['operation'],
  table: string | null,
  statements: number,
  rows: number | null,
) => ({
  connection: 'sqlite',
  operation,
  table,
  statements,
  rows,
});

it.runIf(!phpPresent)('the loader writes (skipped: no php)', (ctx) => ctx.skip(NO_PHP_NOTICE));

describe.skipIf(!phpPresent)('the loader writes', () => {
  afterAll(removeFixtureCopies);

  const dryRun = (extra: RunOptions = {}): RunOptions => ({
    root: LARAVEL_FIXTURE,
    level: 'dryRun',
    ...extra,
  });

  it('counts affected rows for insert, update and delete, and none for unprepared statements or reads', async () => {
    const run = await runScript(
      [
        "DB::table('users')->insert([['name' => 'Eve', 'email' => 'eve@example.test'], ['name' => 'Mallory', 'email' => 'mallory@example.test']]);",
        "User::where('id', '<', 3)->update(['name' => 'Someone']);",
        "User::where('id', 3)->delete();",
        'DB::unprepared("update posts set title = \'x\' where id = 1");',
        'User::count();',
      ].join('\n'),
      dryRun(),
    );
    expect(ofType(run, 'query').map((query) => query.rows)).toEqual([2, 2, 1, null, null]);
    expect(writesOf(run)).toEqual([
      write('insert', 'users', 1, 2),
      write('update', 'users', 1, 2),
      write('delete', 'users', 1, 1),
      write('update', 'posts', 1, null),
    ]);
    expect(statuses(run).slice(-2)).toEqual(['rolledBack', 'complete']);
    const kinds = run.events
      .filter((event) => event.type !== 'output' && event.type !== 'query')
      .map((e) => e.type);
    expect(kinds.slice(-3)).toEqual(['writes', 'status', 'status']);
  });

  it('totals every statement, past the 1,000-event cap', async () => {
    const run = await runScript(
      "for ($i = 0; $i < 1001; $i++) { DB::update('update users set name = name where id = 1'); }",
      dryRun(),
    );
    expect(ofType(run, 'query')).toHaveLength(1000);
    expect(ofType(run, 'status')).toContainEqual({ type: 'status', code: 'truncated', detail: 'queries' });
    expect(writesOf(run)).toEqual([write('update', 'users', 1001, 1001)]);
  });

  it('names DDL, upserts and a delete behind a WITH list', async () => {
    const run = await runScript(
      [
        "Schema::create('flights', fn ($table) => $table->id());",
        "User::upsert([['name' => 'Ada L.', 'email' => 'ada@example.test', 'status' => 'active']], ['email'], ['name']);",
        "DB::delete('with x as (select id from posts where user_id = ?) delete from posts where id in (select id from x)', [2]);",
      ].join('\n'),
      dryRun(),
    );
    expect(writesOf(run)).toEqual([
      expect.objectContaining({ operation: 'ddl', table: 'flights', statements: 1 }),
      expect.objectContaining({ operation: 'insert', table: 'users', statements: 1 }),
      write('delete', 'posts', 1, 2),
    ]);
  });

  it('reports the writes of a Write run before complete, and an empty list when there are none', async () => {
    const root = await fixtureCopy();
    const run = await runScript("User::where('id', 3)->update(['name' => 'L.']);", { root, level: 'write' });
    expect(writesOf(run)).toEqual([write('update', 'users', 1, 1)]);
    expect(statuses(run)).toEqual(['started', 'complete']);
    expect(writesOf(await runScript('User::count()', { root, level: 'write' }))).toEqual([]);
  });

  it('counts every statement of a SQL text, with their rows unknown', async () => {
    const root = await fixtureCopy();
    const run = await runScript(
      `DB::unprepared("UPDATE users SET name = 'X' WHERE id = 1; DELETE FROM users WHERE id = 3;");`,
      { root, level: 'dryRun' },
    );
    expect(writesOf(run)).toEqual([write('update', 'users', 1, null), write('delete', 'users', 1, null)]);
  });

  it('reads the operation and table of statements', async () => {
    const run = await runScript(
      [
        'echo json_encode(array_map(fn ($s) => \\SuiteCode\\Statement::writes($s[0], $s[1]), [',
        "  ['select * from users', 'sqlite'],",
        "  ['  /* c */ (select 1)', 'mysql'],",
        '  [\'insert or replace into "main"."users" (id) values (1)\', \'sqlite\'],',
        "  ['REPLACE INTO `shop`.`orders` VALUES (1)', 'mysql'],",
        "  ['insert into users (email) values (?) on conflict (email) do update set name = excluded.name', 'pgsql'],",
        "  ['update low_priority ignore `users` set a = 1', 'mysql'],",
        "  ['delete u from users u join posts p on p.user_id = u.id', 'mysql'],",
        "  ['truncate table \"users\" restart identity cascade', 'pgsql'],",
        "  ['DROP TABLE IF EXISTS flights', 'mysql'],",
        "  ['create index users_email on users (email)', 'sqlite'],",
        "  ['PRAGMA table_info(users)', 'sqlite'],",
        "  ['PRAGMA foreign_keys = ON', 'sqlite'],",
        "  ['WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM t WHERE n < 3) SELECT * FROM t', 'pgsql'],",
        "  ['with a as (select 1), b as materialized (select 2) update posts set title = $$x)$$', 'pgsql'],",
        "  ['SET NAMES utf8mb4', 'mysql'],",
        "  ['show tables', 'mysql'],",
        "  ['update a set b = \\';\\'; select 1; delete from c;', 'mysql'],",
        "  [' -- nothing', 'sqlite'],",
        ']));',
      ].join('\n'),
    );
    expect(JSON.parse(stdout(run))).toEqual([
      [[null, null]],
      [[null, null]],
      [['insert', 'main.users']],
      [['insert', 'shop.orders']],
      [['insert', 'users']],
      [['update', 'users']],
      [['delete', 'users']],
      [['truncate', 'users']],
      [['ddl', 'flights']],
      [['ddl', null]],
      [[null, null]],
      [['other', null]],
      [[null, null]],
      [['update', 'posts']],
      [['other', null]],
      [[null, null]],
      [
        ['update', 'a'],
        [null, null],
        ['delete', 'c'],
      ],
      [],
    ]);
  });

  it('counts the writes of every reading the guard checks, so a dry run shows what any server mode would run', async () => {
    const cases = [
      // NO_BACKSLASH_ESCAPES ends the string at \' and runs the delete.
      ["UPDATE a SET p = 'x\\'; DELETE FROM b", 'mysql'],
      // standard_conforming_strings off ends the string at \'' and runs the delete.
      ["UPDATE a SET p = 'x\\''; DELETE FROM b; --'", 'pgsql'],
      // Readings that agree count each statement once.
      ["UPDATE a SET p = 'x\\\\'; UPDATE a SET p = 'y'", 'mysql'],
    ];
    const input = Buffer.from(JSON.stringify(cases)).toString('base64');
    const run = await runScript(
      `echo json_encode(array_map(fn ($s) => \\SuiteCode\\Statement::writes($s[0], $s[1]), json_decode(base64_decode('${input}'), true)));`,
    );
    expect(JSON.parse(stdout(run))).toEqual([
      [
        ['update', 'a'],
        ['delete', 'b'],
      ],
      [
        ['update', 'a'],
        ['delete', 'b'],
      ],
      [
        ['update', 'a'],
        ['update', 'a'],
      ],
    ]);
  });

  describe('Apply', () => {
    const LINUS = "User::where('email', 'linus@example.test')->delete();";

    it('commits when the writes match its dry run, and the next run sees it', async () => {
      const root = await fixtureCopy();
      const run = await runScript(LINUS, {
        root,
        level: 'apply',
        expectWrites: [write('delete', 'users', 1, 1)],
      });
      expect(writesOf(run)).toEqual([write('delete', 'users', 1, 1)]);
      expect(ofType(run, 'status').slice(-2)).toEqual([
        { type: 'status', code: 'applied', detail: 'sqlite' },
        { type: 'status', code: 'complete' },
      ]);
      expect(await userCount(root)).toEqual({ type: 'int', value: '2' });
    });

    it('rolls back everything with applyMismatch when the writes differ', async () => {
      const root = await fixtureCopy();
      const run = await runScript("User::where('status', 'active')->delete();", {
        root,
        level: 'apply',
        expectWrites: [write('delete', 'users', 1, 1)],
      });
      expect(writesOf(run)).toEqual([write('delete', 'users', 1, 2)]);
      expect(statuses(run)).toEqual(['started', 'applyMismatch', 'complete']);
      expect(await userCount(root)).toEqual({ type: 'int', value: '3' });
    });

    it('commits nothing when the code throws', async () => {
      const root = await fixtureCopy();
      const run = await runScript(`${LINUS}\nthrow new RuntimeException('stop');`, {
        root,
        level: 'apply',
        expectWrites: [write('delete', 'users', 1, 1)],
      });
      expect(statuses(run)).toEqual(['started', 'rolledBack', 'complete']);
      expect(await userCount(root)).toEqual({ type: 'int', value: '3' });
    });

    it('is guarded like a Dry run', async () => {
      const root = await fixtureCopy();
      const run = await runScript(`${LINUS}\nDB::commit();`, {
        root,
        level: 'apply',
        expectWrites: [write('delete', 'users', 1, 1)],
      });
      expect(statuses(run)).toEqual(['started', 'statementBlocked', 'rolledBack', 'complete']);
      expect(await userCount(root)).toEqual({ type: 'int', value: '3' });
    });

    it('runs after-commit callbacks only when an Apply commits', async () => {
      const code = `DB::afterCommit(fn () => print('after-commit'));\n${LINUS}`;
      const dry = await runScript(code, dryRun());
      expect(stdout(dry)).toBe('');
      expect(writesOf(dry)).toEqual([write('delete', 'users', 1, 1)]);
      const root = await fixtureCopy();
      const applied = await runScript(code, { root, level: 'apply', expectWrites: writesOf(dry) });
      expect(statuses(applied)).toContain('applied');
      expect(stdout(applied)).toBe('after-commit');
    });
  });
});
