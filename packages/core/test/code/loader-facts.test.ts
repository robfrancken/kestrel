import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { CodeRunEvent } from '@suite/contracts';

import { hasPhp, LARAVEL_FIXTURE, NO_PHP_NOTICE, runScript, type RunOptions, type ScriptRun } from './php';

// Query-lens design §3.2 and §3.6 "Loader": the facts the loader adds to query events (origin, scratchpad line,
// driver, database, values as PDO received them), `hidden` on models and the failing query on exception events.

const phpPresent = hasPhp();
if (!phpPresent) console.warn(`loader-facts.test.ts: ${NO_PHP_NOTICE}, so these tests are skipped`);

type Event<T extends CodeRunEvent['type']> = Extract<CodeRunEvent, { type: T }>;

const ofType = <T extends CodeRunEvent['type']>(run: ScriptRun, type: T): Array<Event<T>> =>
  run.events.filter((event): event is Event<T> => event.type === type);
const stdout = (run: ScriptRun) =>
  ofType(run, 'output')
    .filter((event) => event.stream === 'stdout')
    .map((event) => event.text)
    .join('');

const app = (extra: RunOptions = {}): RunOptions => ({ root: LARAVEL_FIXTURE, ...extra });
const DATABASE = join(LARAVEL_FIXTURE, 'database', 'database.sqlite');
const SECOND = join(LARAVEL_FIXTURE, 'database', 'second.sqlite');

/** The run's query events, asserting it ended without an exception. */
async function queries(code: string, options: RunOptions = app()): Promise<Array<Event<'query'>>> {
  const run = await runScript(code, options);
  expect(ofType(run, 'exception'), JSON.stringify(run.events)).toEqual([]);
  return ofType(run, 'query');
}

it.runIf(!phpPresent)('the loader facts (skipped: no php)', (ctx) => ctx.skip(NO_PHP_NOTICE));

describe.skipIf(!phpPresent)('the loader facts', () => {
  describe('origin and scratchpad line', () => {
    it('points a query on line 2 at code://test:2', async () => {
      const [query] = await queries("$a = 1;\nDB::select('select 1');");
      expect(query).toMatchObject({ origin: { file: 'code://test', line: 2 }, scratchpadLine: 2 });
    });

    it('points a query an app class runs at that file, relative to the root, and keeps the scratchpad line', async () => {
      const [query] = await queries('Reports::activeUsers();');
      expect(query).toMatchObject({
        origin: { file: 'app/Support/Reports.php', line: 12 },
        scratchpadLine: 1,
      });
    });

    it('traces a query in a closure a collection calls back to its scratchpad line', async () => {
      const found = await queries("\ncollect([1, 2])->each(fn ($i) => DB::select('select ?', [$i]));");
      expect(found.map((query) => [query.origin, query.scratchpadLine])).toEqual([
        [{ file: 'code://test', line: 2 }, 2],
        [{ file: 'code://test', line: 2 }, 2],
      ]);
    });

    it('walks synthetic frames: vendor-only gives no origin, and Windows paths map under their root', async () => {
      const run = await runScript(
        [
          'echo json_encode([',
          "  \\SuiteCode\\Frames::origin([['file' => '/srv/app/vendor/laravel/x.php', 'line' => 3], ['function' => 'f']]),",
          "  \\SuiteCode\\Frames::relative('C:\\\\app\\\\x.php', ['C:/app']),",
          "  \\SuiteCode\\Frames::relative('c:\\\\app\\\\sub\\\\y.php', ['C:/app/']),",
          "  \\SuiteCode\\Frames::relative('/srv/other.php', ['/var/www/app', '/srv/app']),",
          "  \\SuiteCode\\Frames::relative('/var/www/app/routes/web.php', ['/var/www/current', '/var/www/app']),",
          ']);',
        ].join('\n'),
      );
      expect(JSON.parse(stdout(run))).toEqual([
        [null, null],
        'x.php',
        'sub/y.php',
        '/srv/other.php',
        'routes/web.php',
      ]);
    });
  });

  describe('values as PDO received them', () => {
    it('sends booleans as integers and dates in the grammar’s format', async () => {
      const [query] = await queries(
        "DB::select('select ?, ?', [true, \\Illuminate\\Support\\Carbon::create(2026, 1, 2, 3, 4, 5)]);",
      );
      expect(query).toMatchObject({ bindings: [1, '2026-01-02 03:04:05'], altered: false });
    });

    it('marks a cut string, invalid UTF-8 and an integer past 2^53 as altered, the integer as decimal text', async () => {
      const found = await queries(
        [
          "DB::select('select ?', [str_repeat('a', 20000)]);",
          'DB::select(\'select ?\', ["\\xff"]);',
          "DB::select('select ?', [PHP_INT_MAX]);",
          "DB::select('select ?', [9007199254740991]);",
          "DB::select('select ?', ['plain']);",
        ].join('\n'),
      );
      expect(found.map((query) => query.altered)).toEqual([true, true, true, false, false]);
      expect((found[0]?.bindings[0] as string).length).toBe(10_240);
      expect(found[2]?.bindings).toEqual(['9223372036854775807']);
      expect(found[3]?.bindings).toEqual([9007199254740991]);
    });

    it('marks a value that isn’t a scalar as altered', async () => {
      const run = await runScript(
        "echo json_encode([\\SuiteCode\\Bindings::encode(null, [new stdClass]), \\SuiteCode\\Bindings::encode(null, ['a', 1, 1.5, null])]);",
      );
      expect(JSON.parse(stdout(run))).toEqual([
        [['stdClass'], true],
        [['a', 1, 1.5, null], false],
      ]);
    });
  });

  it('names the driver and the database of each connection', async () => {
    const found = await queries("User::count();\nDB::connection('second')->table('notes')->count();");
    expect(found.map((query) => [query.connection, query.driver, query.database])).toEqual([
      ['sqlite', 'sqlite', DATABASE],
      ['second', 'sqlite', SECOND],
    ]);
    expect(found.every((query) => query.rows === null)).toBe(true);
  });

  it('lists the attributes a model hides', async () => {
    const run = await runScript('Member::first()', app());
    expect(ofType(run, 'result')[0]?.node).toMatchObject({ type: 'model', hidden: ['email'] });
    const user = await runScript('User::first()', app());
    expect(ofType(user, 'result')[0]?.node).not.toHaveProperty('hidden');
  });

  it('adds the failing query to the exception of a QueryException', async () => {
    const run = await runScript("DB::select('select * from missing where id = ?', [5]);", app());
    const [exception] = ofType(run, 'exception');
    expect(exception?.class).toBe('Illuminate\\Database\\QueryException');
    expect(exception?.query).toEqual({
      sql: 'select * from missing where id = ?',
      bindings: [5],
      connection: 'sqlite',
      driver: 'sqlite',
      database: DATABASE,
      altered: false,
    });
  });

  it('adds no query to other exceptions', async () => {
    const run = await runScript("throw new RuntimeException('no');", app());
    expect(ofType(run, 'exception')[0]).not.toHaveProperty('query');
  });
});
