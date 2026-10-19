import { CodeLintFindingSchema, type CodeLintRule } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { lint } from '#mock-core/applets/code/lint';
import { setup } from '../helpers';

// The mock's lint (query-lens design §5.6; C7 Task 3): the spans C6a's Task 6 defines, 1-based, end exclusive.

type Span = [line: number, column: number, endLine: number, endColumn: number];
const spans = (code: string): Array<[CodeLintRule, ...Span]> =>
  lint(code).map((f) => [f.rule, f.line, f.column, f.endLine, f.endColumn]);

describe('the shared contract corpus', () => {
  it.each<[string, Array<[CodeLintRule, ...Span]>]>([
    ['User::truncate();', [['truncate', 1, 1, 1, 15]]],
    ['// User::truncate();', []],
    ["$s = 'User::truncate()';", []],
    ['Mail::to($u)->send($m);', [['sideEffect', 1, 1, 1, 9]]],
    ["exec('ls');", [['shell', 1, 1, 1, 5]]],
    ['$u->forceDelete();', [['forceDelete', 1, 5, 1, 16]]],
  ])('%s', (code, expected) => {
    expect(spans(code)).toEqual(expected);
  });

  it('gives each finding its rule’s severity', () => {
    expect(lint('User::truncate(); Mail::fake();').map((f) => [f.rule, f.severity])).toEqual([
      ['truncate', 'danger'],
      ['sideEffect', 'warning'],
    ]);
    for (const finding of lint('User::truncate(); exec("x"); DB::commit();'))
      expect(CodeLintFindingSchema.safeParse(finding).success).toBe(true);
  });
});

describe('every rule', () => {
  it.each<[string, Array<[CodeLintRule, ...Span]>]>([
    ['DB::table("users")->truncate();', [['truncate', 1, 21, 1, 29]]],
    ['Post::forceDelete();', [['forceDelete', 1, 1, 1, 18]]],
    ["DB::statement('drop table x');", [['rawStatement', 1, 1, 1, 14]]],
    ['DB::unprepared($sql);', [['rawStatement', 1, 1, 1, 15]]],
    ['$c->getPdo();', [['rawStatement', 1, 5, 1, 11]]],
    ['$pdo = new \\PDO($dsn);', [['rawStatement', 1, 8, 1, 16]]],
    ["Artisan::call('migrate:fresh');", [['migrate', 1, 1, 1, 14]]],
    ["Artisan::queue('db:seed');", [['migrate', 1, 1, 1, 15]]],
    ["Artisan::call('cache:clear');", [['artisan', 1, 1, 1, 14]]],
    ['Artisan::call($command);', [['artisan', 1, 1, 1, 14]]],
    ["Schema::drop('users');", [['schema', 1, 1, 1, 13]]],
    ["Schema::hasTable('users');", []],
    ["Schema::connection('pg')->dropIfExists('x');", [['schema', 1, 1, 1, 39]]],
    ["Schema::connection('pg')->getTables();", []],
    ['shell_exec("ls");', [['shell', 1, 1, 1, 11]]],
    ['$out = `ls -la`;', [['shell', 1, 8, 1, 16]]],
    ["Process::run('ls');", [['shell', 1, 1, 1, 13]]],
    ['$x->exec($sql);', []],
    ['function exec() {}', []],
    ['DB::rollBack();', [['transactionControl', 1, 1, 1, 13]]],
    ['$db->commit();', [['transactionControl', 1, 6, 1, 12]]],
    ['$user->notify($n);', [['sideEffect', 1, 8, 1, 14]]],
    ['dispatch(new Job());', [['sideEffect', 1, 1, 1, 9]]],
    ['Event::dispatch($e);', [['sideEffect', 1, 1, 1, 16]]],
    ["Http::get('https://example.test');", [['sideEffect', 1, 1, 1, 10]]],
    ["Storage::put('a.txt', 'x');", [['sideEffect', 1, 1, 1, 13]]],
    ["Storage::get('a.txt');", []],
    ["Storage::disk('s3')->put('a', 'b');", [['sideEffect', 1, 1, 1, 25]]],
    ["Storage::disk('s3')->exists('a');", []],
    ["File::delete('/tmp/x');", [['sideEffect', 1, 1, 1, 13]]],
    ["unlink('/tmp/x');", [['sideEffect', 1, 1, 1, 7]]],
    ["Cache::forget('k');", [['sideEffect', 1, 1, 1, 14]]],
    ["Cache::get('k');", []],
    ["Redis::set('k', 1);", [['sideEffect', 1, 1, 1, 11]]],
  ])('%s', (code, expected) => {
    expect(spans(code)).toEqual(expected);
  });

  it('reads names case-insensitively', () => {
    expect(spans('user::TRUNCATE(); EXEC("x");')).toEqual([
      ['truncate', 1, 1, 1, 15],
      ['shell', 1, 19, 1, 23],
    ]);
  });
});

describe('what the scanner leaves out', () => {
  it('flags nothing in comments, strings, heredoc or nowdoc', () => {
    const code = [
      '# User::truncate();',
      '/* exec("rm"); */',
      '/** DB::statement() */',
      '$a = "User::truncate() {$x}";',
      "$b = 'exec(\\'ls\\')';",
      '$c = <<<SQL',
      'User::truncate();',
      'SQL;',
      "$d = <<<'TXT'",
      '  exec("ls");',
      '  TXT;',
      'return 1;',
    ].join('\n');
    expect(lint(code)).toEqual([]);
  });

  it('reads #[ as an attribute, not a comment, and skips inline HTML', () => {
    expect(spans('#[Attr] exec("x");')).toEqual([['shell', 1, 9, 1, 13]]);
    expect(spans('?> exec("x") <?php exec("y");')).toEqual([['shell', 1, 20, 1, 24]]);
  });

  it('gives the same positions with CRLF line ends', () => {
    expect(spans('$a = 1;\r\n// x\r\nUser::truncate();')).toEqual([['truncate', 3, 1, 3, 15]]);
  });

  it('serves code.lint', async () => {
    const { core, close } = setup();
    expect(await core.code.lint({ code: '$u->forceDelete();' })).toEqual([
      { rule: 'forceDelete', severity: 'danger', line: 1, column: 5, endLine: 1, endColumn: 16 },
    ]);
    close();
  });
});
