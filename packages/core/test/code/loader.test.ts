import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CodeRunEvent, CodeValueNode } from '@suite/contracts';

import { buildScript, CODE_RUN_LIMITS, newMarker } from '#core/applets/code/script';
import { hasPhp, NO_PHP_NOTICE, runRawScript, runScript, type RunOptions, type ScriptRun } from './php';

// Run-code design §3.2 and §7 "Loader": the PHP loader, run through the local `php` against the fixture apps.

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const laravel = join(fixtures, 'laravel');
const plain = join(fixtures, 'plain');

const phpPresent = hasPhp();
const SKIP_NOTICE = `${NO_PHP_NOTICE}: the PHP loader tests are skipped (install PHP 8.1+ to run them)`;
if (!phpPresent) console.warn(`loader.test.ts: ${SKIP_NOTICE}`);

type Node<T extends CodeValueNode['type']> = Extract<CodeValueNode, { type: T }>;
type Event<T extends CodeRunEvent['type']> = Extract<CodeRunEvent, { type: T }>;

const ofType = <T extends CodeRunEvent['type']>(run: ScriptRun, type: T): Array<Event<T>> =>
  run.events.filter((event): event is Event<T> => event.type === type);
const statuses = (run: ScriptRun) => ofType(run, 'status').map((event) => event.code);
const stdout = (run: ScriptRun) =>
  ofType(run, 'output')
    .filter((event) => event.stream === 'stdout')
    .map((event) => event.text)
    .join('');

/** The run's single result node, asserting the run ended normally. */
function resultOf(run: ScriptRun): CodeValueNode {
  const results = ofType(run, 'result');
  expect(ofType(run, 'exception'), JSON.stringify(run.events)).toEqual([]);
  expect(results, JSON.stringify(run.events)).toHaveLength(1);
  expect(run.events.filter((event) => event.type !== 'output').at(-1)).toEqual({
    type: 'status',
    code: 'complete',
  });
  return (results[0] as Event<'result'>).node;
}

const as = <T extends CodeValueNode['type']>(node: CodeValueNode | undefined, type: T): Node<T> => {
  expect(node?.type).toBe(type);
  return node as Node<T>;
};

const entry = (entries: Array<{ key: string | number; value: CodeValueNode }>, key: string | number) =>
  entries.find((e) => e.key === key)?.value;

const value = async (code: string, options?: RunOptions) => resultOf(await runScript(code, options));

it.runIf(!phpPresent)('the PHP loader (skipped: no php)', (ctx) => ctx.skip(SKIP_NOTICE));

describe.skipIf(!phpPresent)('the PHP loader', () => {
  beforeAll(() => {
    const setup = spawnSync('node', [join(fixtures, 'setup.mjs')], { encoding: 'utf8' });
    if (setup.status !== 0) throw new Error(`code:fixtures failed:\n${setup.stdout}\n${setup.stderr}`);
    // A fresh seed, so the counts below hold whatever earlier runs did.
    const seed = spawnSync('php', ['artisan', 'migrate:fresh', '--seed', '--force', '--no-interaction'], {
      cwd: laravel,
      encoding: 'utf8',
    });
    if (seed.status !== 0) throw new Error(`seeding failed:\n${seed.stdout}\n${seed.stderr}`);
  }, 180_000);

  describe('a run', () => {
    it('reports started with the PHP version, then the result, then complete', async () => {
      const run = await runScript('return 1;');
      const version = spawnSync('php', ['-r', 'echo PHP_VERSION;'], { encoding: 'utf8' }).stdout;
      expect(run.events[0]).toEqual({ type: 'status', code: 'started', detail: version });
      expect(run.events.slice(1)).toEqual([
        { type: 'result', node: { type: 'int', value: '1' } },
        { type: 'status', code: 'complete' },
      ]);
      expect(run.exitCode).toBe(0);
    });

    it('streams echoed text as stdout output, in order with the other events', async () => {
      const run = await runScript("echo 'a'; echo \"b\\n\"; return 'c';");
      expect(stdout(run)).toBe('ab\n');
      expect(run.events.findIndex((e) => e.type === 'output')).toBeLessThan(
        run.events.findIndex((e) => e.type === 'result'),
      );
    });

    it('strips a leading <?php and keeps the line numbers', async () => {
      const run = await runScript("<?php\n\nthrow new Exception('x');");
      expect(ofType(run, 'exception')[0]).toMatchObject({ file: 'code://test', line: 3 });
      expect(await value('<?php return 4;')).toEqual({ type: 'int', value: '4' });
    });

    it('returns the last top-level expression without a return', async () => {
      expect(await value('$a = 1; $a + 1')).toEqual({ type: 'int', value: '2' });
      expect(await value('$a = 1;\n$a + 2;')).toEqual({ type: 'int', value: '3' });
      expect(await value('$a = 5; if ($a > 1) { $a = 6; }\n$a;')).toEqual({ type: 'int', value: '6' });
      expect(await value('$f = fn () => 7;\n$f();')).toEqual({ type: 'int', value: '7' });
      expect(await value('$x = match (2) { 1 => "a", 2 => "b" };')).toMatchObject({ value: 'b' });
      expect(await value('function twice(int $n): int { return $n * 2; } twice(4);')).toEqual({
        type: 'int',
        value: '8',
      });
    });

    it('keeps an explicit return and returns null when the last statement is not an expression', async () => {
      expect(await value('$a = 1; return $a; $a + 10;')).toEqual({ type: 'int', value: '1' });
      expect(await value('$a = 1; if ($a) { $a = 2; }')).toEqual({ type: 'null' });
      expect(await value("echo '';")).toEqual({ type: 'null' });
      expect(await value('')).toEqual({ type: 'null' });
    });

    it('gives the code no access to the loader’s variables', async () => {
      expect(
        await value('isset($code) || isset($options) || isset($this) ? "leak" : get_defined_vars()'),
      ).toEqual({ type: 'array', count: 0, list: true, items: [], truncated: false });
    });

    it('reports a parse error as an exception on the scratchpad', async () => {
      const run = await runScript('$a = ;');
      expect(ofType(run, 'exception')[0]).toMatchObject({
        class: 'ParseError',
        file: 'code://test',
        line: 1,
      });
      expect(run.events.at(-1)).toEqual({ type: 'status', code: 'complete' });
    });
  });

  describe('encoding', () => {
    it('encodes scalars', async () => {
      expect(await value('null')).toEqual({ type: 'null' });
      expect(await value('true')).toEqual({ type: 'bool', value: true });
      expect(await value('PHP_INT_MAX')).toEqual({ type: 'int', value: '9223372036854775807' });
      expect(await value('-12')).toEqual({ type: 'int', value: '-12' });
      expect(await value('1.5')).toEqual({ type: 'float', value: 1.5 });
      expect(await value('2.0')).toEqual({ type: 'float', value: 2 });
      expect(await value('NAN')).toEqual({ type: 'float', value: 'NAN' });
      expect(await value('INF')).toEqual({ type: 'float', value: 'INF' });
      expect(await value('-INF')).toEqual({ type: 'float', value: '-INF' });
      expect(await value("'héllo'")).toEqual({ type: 'string', value: 'héllo', length: 6, truncated: false });
    });

    it('encodes lists and keyed arrays', async () => {
      expect(await value("[1, 'a']")).toEqual({
        type: 'array',
        count: 2,
        list: true,
        items: [
          { key: 0, value: { type: 'int', value: '1' } },
          { key: 1, value: { type: 'string', value: 'a', length: 1, truncated: false } },
        ],
        truncated: false,
      });
      const keyed = as(await value("['x' => null, 5 => false]"), 'array');
      expect(keyed).toMatchObject({ count: 2, list: false, truncated: false });
      expect(keyed.items).toEqual([
        { key: 'x', value: { type: 'null' } },
        { key: 5, value: { type: 'bool', value: false } },
      ]);
    });

    it('encodes objects with their properties and visibility', async () => {
      const node = as(
        await value(
          '#[AllowDynamicProperties] class Box { public $a = 1; protected $b = 2; private $c = 3; }\n$o = new Box; $o->d = 4; $o;',
        ),
        'object',
      );
      expect(node).toMatchObject({ class: 'Box', truncated: false });
      expect(node.id).toEqual(expect.any(Number));
      expect(node.properties).toEqual([
        { name: 'a', visibility: 'public', value: { type: 'int', value: '1' } },
        { name: 'b', visibility: 'protected', value: { type: 'int', value: '2' } },
        { name: 'c', visibility: 'private', value: { type: 'int', value: '3' } },
        { name: 'd', visibility: 'public', value: { type: 'int', value: '4' } },
      ]);
    });

    it('encodes dates as ISO-8601 with the offset and the timezone name', async () => {
      expect(
        await value("new DateTimeImmutable('2026-01-02 03:04:05', new DateTimeZone('Europe/Amsterdam'))"),
      ).toEqual({
        type: 'date',
        class: 'DateTimeImmutable',
        iso: '2026-01-02T03:04:05+01:00',
        timezone: 'Europe/Amsterdam',
      });
      expect(await value("new DateTime('2026-01-02 03:04:05.25', new DateTimeZone('UTC'))")).toMatchObject({
        iso: '2026-01-02T03:04:05.250000+00:00',
        timezone: 'UTC',
      });
    });

    it('encodes enums as Class::Case with the backing value', async () => {
      expect(await value("enum Suit: string { case Hearts = 'H'; }\nSuit::Hearts;")).toEqual({
        type: 'enum',
        class: 'Suit',
        case: 'Hearts',
        value: 'H',
      });
      expect(await value('enum Flag { case On; }\nFlag::On;')).toEqual({
        type: 'enum',
        class: 'Flag',
        case: 'On',
        value: null,
      });
    });

    it('encodes resources and closures', async () => {
      expect(await value("fopen('php://memory', 'r')")).toEqual({ type: 'resource', kind: 'stream' });
      expect(await value("$f = fopen('php://memory', 'r'); fclose($f); $f;")).toEqual({
        type: 'resource',
        kind: 'closed',
      });
      expect(await value('$a = 1;\n$f = function () { return 1; };\n$f;')).toEqual({
        type: 'closure',
        file: 'code://test',
        line: 2,
      });
      expect(await value('strlen(...)')).toEqual({ type: 'closure', file: null, line: null });
    });

    it('marks recursion', async () => {
      const node = as(await value('$o = new stdClass; $o->self = $o; $o;'), 'object');
      expect(node.properties[0]?.value).toEqual({
        type: 'truncated',
        reason: 'recursion',
        class: 'stdClass',
      });
    });

    it('cuts nesting deeper than limits.depth', async () => {
      // Six levels of arrays are shown; the seventh is cut.
      let node: CodeValueNode | undefined = await value('[[[[[[[1]]]]]]]');
      for (let level = 1; level <= 6; level += 1) {
        const array: Node<'array'> = as(node, 'array');
        expect(array.truncated).toBe(false);
        node = array.items[0]?.value;
      }
      expect(node).toEqual({ type: 'truncated', reason: 'depth', class: null });
      let objects: CodeValueNode | undefined = await value(
        '$o = new stdClass; $n = $o; for ($i = 0; $i < 7; $i++) { $n->next = new stdClass; $n = $n->next; } $o;',
      );
      for (let level = 1; level <= 6; level += 1) objects = as(objects, 'object').properties[0]?.value;
      expect(objects).toEqual({ type: 'truncated', reason: 'depth', class: 'stdClass' });
    });

    it('lists at most limits.items entries', async () => {
      const node = as(await value('range(1, 501)'), 'array');
      expect(node).toMatchObject({ count: 501, list: true, truncated: true });
      expect(node.items).toHaveLength(500);
      expect(node.items.at(-1)).toEqual({ key: 499, value: { type: 'int', value: '500' } });
    });

    it('cuts strings longer than limits.stringBytes', async () => {
      const node = as(await value("str_repeat('ab', 10240)"), 'string');
      expect(node).toMatchObject({ length: 20_480, truncated: true });
      expect(node.value).toHaveLength(10_240);
      // A cut never splits a multi-byte character.
      const multi = as(await value("'a' . str_repeat('é', 6000)"), 'string');
      expect(multi.truncated).toBe(true);
      expect(Buffer.byteLength(multi.value)).toBeLessThanOrEqual(10_240);
      expect(multi.value).not.toContain('�');
    });

    it('stops at limits.bytes in all', async () => {
      const node = as(await value("array_fill(0, 200, str_repeat('x', 10000))"), 'array');
      expect(node.truncated).toBe(true);
      expect(node.items.at(-1)?.value).toEqual({ type: 'truncated', reason: 'size', class: null });
      const total = JSON.stringify(node).length;
      expect(total).toBeGreaterThan(900_000);
      expect(total).toBeLessThan(1_200_000);
    });

    it('applies the limits it is given', async () => {
      const node = as(await value('[1, 2, 3]', { limits: { items: 2 } }), 'array');
      expect(node).toMatchObject({ count: 3, truncated: true });
      expect(node.items).toHaveLength(2);
    });
  });

  describe('exceptions', () => {
    it('maps the scratchpad’s lines and lists the previous exceptions', async () => {
      const run = await runScript(
        "$a = 1;\nfunction fail() { throw new RuntimeException('boom', 7, new LogicException('inner')); }\nfail();",
      );
      const [exception] = ofType(run, 'exception');
      expect(exception).toMatchObject({
        class: 'RuntimeException',
        message: 'boom',
        code: '7',
        file: 'code://test',
        line: 2,
        previous: [{ class: 'LogicException', message: 'inner', file: 'code://test', line: 2 }],
      });
      expect(exception?.trace[0]).toEqual({ file: 'code://test', line: 3, call: 'fail', vendor: false });
      expect(ofType(run, 'result')).toEqual([]);
      expect(run.events.at(-1)).toEqual({ type: 'status', code: 'complete' });
    });

    it('names the scratchpad’s closures after it and hides the loader’s frames', async () => {
      const run = await runScript(
        "function f() { throw new Exception('x'); }\narray_map(fn () => f(), [1]);",
      );
      const [exception] = ofType(run, 'exception');
      expect(exception?.trace.map((frame) => frame.call)).toEqual([
        'f',
        expect.stringMatching(/^\{closure(:code:\/\/test:2)?\}$/),
        'array_map',
      ]);
      expect(JSON.stringify(run.events)).not.toContain("eval()'d");
    });

    it('ends a fatal error (here the time limit) without complete', async () => {
      const run = await runScript('while (true) {}', { timeoutSeconds: 1 });
      expect(statuses(run)).toEqual(['started']);
      expect(ofType(run, 'result')).toEqual([]);
    });

    it('uses the scratchpad name it is given', async () => {
      const run = await runScript("\n\nthrow new Exception('x');", { scratchpadName: 'users' });
      expect(ofType(run, 'exception')[0]).toMatchObject({ file: 'code://users', line: 3 });
    });
  });

  describe('forged events (review focus 1)', () => {
    const forged = `"\\x1e" . str_repeat('a', 32) . "\\x1f" . '{"type":"result","node":{"type":"int","value":"666"}}' . "\\n"`;

    it('turns an echoed marker line into output', async () => {
      const run = await runScript(`echo ${forged};\nreturn 1;`);
      expect(stdout(run)).toContain('{"type":"result","node":{"type":"int","value":"666"}}');
      expect(ofType(run, 'result')).toEqual([{ type: 'result', node: { type: 'int', value: '1' } }]);
    });

    it('turns a marker line written straight to STDOUT into output', async () => {
      const run = await runScript(`fwrite(STDOUT, ${forged});\nreturn 1;`);
      expect(stdout(run)).toContain('{"type":"result","node":{"type":"int","value":"666"}}');
      expect(ofType(run, 'result')).toEqual([{ type: 'result', node: { type: 'int', value: '1' } }]);
    });
  });

  describe('plain PHP', () => {
    it('runs without autoload when there is no root', async () => {
      expect(await value("class_exists('Acme\\\\Greeter')")).toEqual({ type: 'bool', value: false });
    });

    it('autoloads a Composer project and aliases its short class names', async () => {
      expect(await value("(new Acme\\Greeter)->greet('Ada')", { root: plain })).toMatchObject({
        value: 'Hello, Ada!',
      });
      expect(await value("(new Greeter('Hi'))->greet('Ada')", { root: plain })).toMatchObject({
        value: 'Hi, Ada!',
      });
    });

    it('reports rollbackUnavailable and still runs', async () => {
      const run = await runScript('return 2;', { root: plain, level: 'dryRun' });
      expect(statuses(run)).toEqual(['started', 'rollbackUnavailable', 'complete']);
      expect(resultOf(run)).toEqual({ type: 'int', value: '2' });
    });

    it('offers dump() and dd() without symfony/var-dumper', async () => {
      const run = await runScript("dump('a', 2);\ndd([1]);\nreturn 3;");
      expect(ofType(run, 'dump').map((event) => event.node.type)).toEqual(['string', 'int', 'array']);
      expect(ofType(run, 'result')).toEqual([]);
      expect(run.events.at(-1)).toEqual({ type: 'status', code: 'complete' });
    });

    describe('without vendor/', () => {
      let copy: string;
      beforeAll(() => {
        copy = mkdtempSync(join(tmpdir(), 'suite-code-plain-'));
        cpSync(join(plain, 'composer.json'), join(copy, 'composer.json'));
        cpSync(join(plain, 'src'), join(copy, 'src'), { recursive: true });
      });
      afterAll(() => rmSync(copy, { recursive: true, force: true }));

      it('reports vendorMissing when composer.json exists', async () => {
        const run = await runScript('return 1;', { root: copy });
        expect(run.events).toEqual([{ type: 'status', code: 'vendorMissing' }]);
      });

      it('runs plain PHP in a folder that is not a Composer project', async () => {
        const folder = mkdtempSync(join(tmpdir(), 'suite-code-folder-'));
        try {
          expect(await value('getcwd() === realpath(".")', { root: folder })).toEqual({
            type: 'bool',
            value: true,
          });
        } finally {
          rmSync(folder, { recursive: true, force: true });
        }
      });
    });

    it('reports phpTooOld from the prelude (version check forced true: no old PHP to run it on)', async () => {
      const marker = newMarker();
      const script = buildScript('return 1;', { ...defaults(), marker }).replace(
        'PHP_VERSION_ID < 80100',
        'PHP_VERSION_ID > 0',
      );
      const run = await runRawScript(script, marker);
      const version = spawnSync('php', ['-r', 'echo PHP_VERSION;'], { encoding: 'utf8' }).stdout;
      expect(run.events).toEqual([{ type: 'status', code: 'phpTooOld', detail: version }]);
    });
  });

  describe('Laravel', () => {
    const app = (extra: RunOptions = {}): RunOptions => ({ root: laravel, ...extra });

    it('boots the app and aliases model names', async () => {
      const run = await runScript('User::count()', app());
      expect(statuses(run)).toEqual(['started', 'complete']);
      expect(resultOf(run)).toEqual({ type: 'int', value: '3' });
    });

    it('encodes a model with its attributes and loaded relations', async () => {
      const node = as(await value("User::with('posts')->first()", app()), 'model');
      expect(node).toMatchObject({ class: 'App\\Models\\User', key: 1, exists: true, truncated: false });
      expect(entry(node.attributes, 'name')).toMatchObject({ type: 'string', value: 'Ada' });
      expect(entry(node.attributes, 'status')).toMatchObject({ type: 'string', value: 'active' });
      const posts = as(entry(node.relations, 'posts'), 'collection');
      expect(posts).toMatchObject({ class: 'Illuminate\\Database\\Eloquent\\Collection', count: 3 });
      expect(as(posts.items[0]?.value, 'model')).toMatchObject({ class: 'App\\Models\\Post', exists: true });
    });

    it('encodes collections, Carbon dates and app enums', async () => {
      expect(await value("collect(['a' => 1])", app())).toMatchObject({
        type: 'collection',
        class: 'Illuminate\\Support\\Collection',
        count: 1,
        items: [{ key: 'a', value: { type: 'int', value: '1' } }],
      });
      expect(await value('Post::find(1)->published_at', app())).toEqual({
        type: 'date',
        class: 'Illuminate\\Support\\Carbon',
        iso: '2026-01-02T03:04:05+00:00',
        timezone: 'UTC',
      });
      expect(await value('User::find(3)->status', app())).toEqual({
        type: 'enum',
        class: 'App\\Enums\\Status',
        case: 'Banned',
        value: 'banned',
      });
      expect(await value('new User', app())).toMatchObject({ type: 'model', key: null, exists: false });
    });

    it('captures queries with their bindings and connection', async () => {
      const run = await runScript(
        "User::count();\nPost::where('user_id', 1)->get();\nDB::connection('second')->table('notes')->count();",
        app(),
      );
      const queries = ofType(run, 'query');
      expect(queries).toHaveLength(3);
      expect(queries[0]).toMatchObject({ bindings: [], connection: 'sqlite' });
      expect(queries[0]?.sql).toContain('count(*)');
      expect(queries[1]).toMatchObject({ bindings: [1], connection: 'sqlite' });
      expect(queries[2]).toMatchObject({ connection: 'second' });
      for (const query of queries) expect(query.timeMs).toBeGreaterThanOrEqual(0);
    });

    it('stops capturing at limits.queries and says so once', async () => {
      const run = await runScript('User::count(); User::count(); User::count(); User::count();', {
        ...app(),
        limits: { queries: 2 },
      });
      expect(ofType(run, 'query')).toHaveLength(2);
      expect(ofType(run, 'status').filter((event) => event.code === 'truncated')).toEqual([
        { type: 'status', code: 'truncated', detail: 'queries' },
      ]);
    });

    it('turns dump() into dump events', async () => {
      const run = await runScript("dump('Ada');\ndump(User::first());\nreturn 5;", app());
      const dumps = ofType(run, 'dump');
      expect(dumps[0]?.node).toEqual({ type: 'string', value: 'Ada', length: 3, truncated: false });
      expect(dumps[1]?.node).toMatchObject({ type: 'model', class: 'App\\Models\\User' });
      expect(resultOf(run)).toEqual({ type: 'int', value: '5' });
      expect(stdout(run)).toBe('');
    });

    it('ends the run normally after dd()', async () => {
      const run = await runScript("dd('bye');\nreturn 1;", app());
      expect(ofType(run, 'dump').map((event) => event.node)).toEqual([
        { type: 'string', value: 'bye', length: 3, truncated: false },
      ]);
      expect(ofType(run, 'result')).toEqual([]);
      expect(ofType(run, 'exception')).toEqual([]);
      expect(run.events.at(-1)).toEqual({ type: 'status', code: 'complete' });
    });

    it('flags vendor frames and maps the scratchpad line', async () => {
      const run = await runScript("$a = 1;\n\nUser::query()->whereRaw('nope = 1')->get();", app());
      const [exception] = ofType(run, 'exception');
      expect(exception?.class).toBe('Illuminate\\Database\\QueryException');
      expect(exception?.previous[0]?.class).toBe('PDOException');
      expect(exception?.trace.some((frame) => frame.vendor && frame.file?.includes('/vendor/'))).toBe(true);
      expect(exception?.trace).toContainEqual(
        expect.objectContaining({ file: 'code://test', line: 3, vendor: false }),
      );
    });

    it('reports bootFailed with the boot exception', async () => {
      const run = await runScript('return 1;', app({ env: { FIXTURE_BOOT_FAIL: '1' } }));
      expect(run.events).toEqual([
        {
          type: 'status',
          code: 'bootFailed',
          detail: 'RuntimeException: The fixture was told to fail its boot',
        },
      ]);
    });

    describe('Dry run (run-code review focus 3)', () => {
      const users = async () => value('User::count()', app());
      const notes = async () => value("DB::connection('second')->table('notes')->count()", app());

      it('rolls back the default connection', async () => {
        const run = await runScript(
          'User::query()->delete(); return User::count();',
          app({ level: 'dryRun' }),
        );
        expect(statuses(run)).toEqual(['started', 'rolledBack', 'complete']);
        expect(resultOf(run)).toEqual({ type: 'int', value: '0' });
        expect(await users()).toEqual({ type: 'int', value: '3' });
      });

      it('rolls back after an exception', async () => {
        const run = await runScript(
          "User::query()->delete();\nthrow new Exception('after delete');",
          app({ level: 'dryRun' }),
        );
        expect(ofType(run, 'exception')).toHaveLength(1);
        expect(statuses(run)).toContain('rolledBack');
        expect(await users()).toEqual({ type: 'int', value: '3' });
      });

      it('rolls back after dd()', async () => {
        const run = await runScript('User::query()->delete();\ndd(User::count());', app({ level: 'dryRun' }));
        expect(ofType(run, 'dump')[0]?.node).toEqual({ type: 'int', value: '0' });
        expect(statuses(run)).toEqual(['started', 'rolledBack', 'complete']);
        expect(await users()).toEqual({ type: 'int', value: '3' });
      });

      it('rolls back after exit', async () => {
        const run = await runScript('Post::query()->delete();\nexit(3);', app({ level: 'dryRun' }));
        expect(statuses(run)).toEqual(['started', 'rolledBack', 'complete']);
        expect(await value('Post::count()', app())).toEqual({ type: 'int', value: '5' });
      });

      it('rolls back writes of shutdown functions the code registered', async () => {
        const run = await runScript(
          'register_shutdown_function(fn () => User::query()->delete());\nreturn 1;',
          app({ level: 'dryRun' }),
        );
        expect(statuses(run)).toEqual(['started', 'rolledBack', 'complete']);
        expect(await users()).toEqual({ type: 'int', value: '3' });
      });

      it('rolls back a connection opened during the run', async () => {
        const run = await runScript(
          "DB::connection('second')->table('notes')->delete();\nreturn DB::connection('second')->table('notes')->count();",
          app({ level: 'dryRun' }),
        );
        expect(resultOf(run)).toEqual({ type: 'int', value: '0' });
        expect(await notes()).toEqual({ type: 'int', value: '2' });
      });

      it('does not report rolledBack for a Write run', async () => {
        const run = await runScript('User::count()', app());
        expect(statuses(run)).not.toContain('rolledBack');
      });
    });
  });
});

function defaults() {
  return {
    marker: newMarker(),
    root: null,
    level: 'write' as const,
    expectWrites: null,
    limits: CODE_RUN_LIMITS,
    timeoutSeconds: 30,
    scratchpadName: 'test',
  };
}
