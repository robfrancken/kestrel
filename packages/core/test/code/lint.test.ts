import type { CodeLintFinding } from '@suite/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { lexPhp, lint } from '#core/applets/code/lint';

// Query-lens design §5.6: the pre-run lint.

/** The findings as `rule@line:column-endLine:endColumn`. */
const found = (code: string): string[] =>
  lint(code).map((f) => `${f.rule}@${f.line}:${f.column}-${f.endLine}:${f.endColumn}`);

/** The rules found, in order. */
const rules = (code: string): string[] => lint(code).map((f) => f.rule);

describe('lint: the rules', () => {
  it('truncate: method and static calls, on any class', () => {
    expect(lint('User::truncate();')).toEqual<CodeLintFinding[]>([
      { rule: 'truncate', severity: 'danger', line: 1, column: 1, endLine: 1, endColumn: 15 },
    ]);
    expect(found("DB::table('logs')->truncate();")).toEqual(['truncate@1:20-1:28']);
    expect(found('$query?->truncate();')).toEqual(['truncate@1:10-1:18']);
    expect(found('\\App\\Models\\User::truncate();')).toEqual(['truncate@1:1-1:27']);
    expect(found('$model::truncate();')).toEqual(['truncate@1:1-1:17']);
  });

  it('forceDelete: method and static calls, not a global function', () => {
    expect(found('$user->forceDelete();')).toEqual(['forceDelete@1:8-1:19']);
    expect(found('User::withTrashed()->forceDelete();')).toEqual(['forceDelete@1:22-1:33']);
    expect(found('User::forceDelete(1);')).toEqual(['forceDelete@1:1-1:18']);
    expect(found('forceDelete($user);')).toEqual([]);
  });

  it('rawStatement: DB::statement, unprepared and getPdo, their method forms, and new PDO', () => {
    expect(lint("DB::statement('drop table users');")).toEqual<CodeLintFinding[]>([
      { rule: 'rawStatement', severity: 'danger', line: 1, column: 1, endLine: 1, endColumn: 14 },
    ]);
    expect(found("DB::unprepared('x');")).toEqual(['rawStatement@1:1-1:15']);
    expect(found('DB::getPdo();')).toEqual(['rawStatement@1:1-1:11']);
    expect(found("\\Illuminate\\Support\\Facades\\DB::statement('x');")).toEqual(['rawStatement@1:1-1:42']);
    expect(found("DB::connection('x')->statement('y');")).toEqual(['rawStatement@1:22-1:31']);
    expect(found("$db->unprepared('x');")).toEqual(['rawStatement@1:6-1:16']);
    expect(found('$conn->getPdo();')).toEqual(['rawStatement@1:8-1:14']);
    expect(found("$pdo = new PDO('sqlite::memory:');")).toEqual(['rawStatement@1:8-1:15']);
    expect(found('new \\PDO($dsn);')).toEqual(['rawStatement@1:1-1:9']);
    expect(found("DB::select('select 1'); DB::table('x')->get();")).toEqual([]);
  });

  it('migrate: Artisan::call and Artisan::queue with a migrate, db:wipe or db:seed command', () => {
    expect(lint("Artisan::call('migrate:fresh');")).toEqual<CodeLintFinding[]>([
      { rule: 'migrate', severity: 'danger', line: 1, column: 1, endLine: 1, endColumn: 14 },
    ]);
    expect(rules("Artisan::call('migrate');")).toEqual(['migrate']);
    expect(rules('Artisan::call("db:wipe", [\'--force\' => true]);')).toEqual(['migrate']);
    expect(rules("Artisan::queue('db:seed');")).toEqual(['migrate']);
    expect(rules("\\Illuminate\\Support\\Facades\\Artisan::call('migrate:rollback');")).toEqual(['migrate']);
    expect(rules("Artisan::call(command: 'db:wipe');")).toEqual(['migrate']);
  });

  it('artisan: every other Artisan::call or Artisan::queue, a dynamic command included', () => {
    expect(lint("Artisan::call('cache:clear');")).toEqual<CodeLintFinding[]>([
      { rule: 'artisan', severity: 'warning', line: 1, column: 1, endLine: 1, endColumn: 14 },
    ]);
    expect(rules('Artisan::call($cmd);')).toEqual(['artisan']);
    expect(rules("Artisan::queue('inspire');")).toEqual(['artisan']);
    expect(rules("Artisan::call('mig' . 'rate');")).toEqual(['artisan']);
    expect(rules('Artisan::output();')).toEqual([]);
  });

  it('schema: Schema calls other than has… and get…, judging what Schema::connection(…) chains', () => {
    expect(found("Schema::drop('users');")).toEqual(['schema@1:1-1:13']);
    expect(rules("Schema::create('x', function ($table) {}); Schema::table('x', fn ($t) => 1);")).toEqual([
      'schema',
      'schema',
    ]);
    expect(rules("Schema::dropIfExists('x'); Schema::rename('a', 'b');")).toEqual(['schema', 'schema']);
    expect(
      found("Schema::hasTable('x'); Schema::hasColumn('x', 'y'); Schema::getColumnListing('x');"),
    ).toEqual([]);
    expect(found("Schema::connection('a')->drop('x');")).toEqual(['schema@1:1-1:30']);
    expect(found("Schema::connection('a')\n    ->drop('x');")).toEqual(['schema@1:1-2:11']);
    expect(found("Schema::connection('a')->hasTable('x'); Schema::connection('a');")).toEqual([]);
  });

  it('shell: the global shell functions, backticks and Process', () => {
    expect(found("exec('ls');")).toEqual(['shell@1:1-1:5']);
    expect(found("\\exec('ls');")).toEqual(['shell@1:1-1:6']);
    expect(
      rules("shell_exec('ls'); system('ls'); passthru('ls'); proc_open('ls', [], $p); popen('ls', 'r');"),
    ).toEqual(['shell', 'shell', 'shell', 'shell', 'shell']);
    expect(found('$out = `ls -la`;')).toEqual(['shell@1:8-1:16']);
    expect(found("Process::run('ls');")).toEqual(['shell@1:1-1:13']);
    expect(lint("exec('ls');")[0]?.severity).toBe('danger');
  });

  it('shell: methods, static methods and declarations named like shell functions are not shell calls', () => {
    expect(found("$x->exec('ls'); $x?->system('ls'); Foo::exec(); Foo::popen();")).toEqual([]);
    expect(found('function exec() {} class A { public function system() {} } new Exec();')).toEqual([]);
    expect(found("App\\Support\\exec('ls');")).toEqual([]);
  });

  it('transactionControl: DB::commit, DB::rollBack and their method forms', () => {
    expect(lint('DB::commit();')).toEqual<CodeLintFinding[]>([
      { rule: 'transactionControl', severity: 'warning', line: 1, column: 1, endLine: 1, endColumn: 11 },
    ]);
    expect(found('DB::rollBack();')).toEqual(['transactionControl@1:1-1:13']);
    expect(found('$conn->commit();')).toEqual(['transactionControl@1:8-1:14']);
    expect(found("DB::connection('x')->rollBack();")).toEqual(['transactionControl@1:22-1:30']);
    expect(found('DB::beginTransaction(); DB::transaction(fn () => 1);')).toEqual([]);
  });

  it('sideEffect: mail, notifications, jobs, events, queues and HTTP', () => {
    expect(found('Mail::to($user)->send(new Welcome);')).toEqual(['sideEffect@1:1-1:9']);
    expect(lint('Mail::fake();')).toEqual<CodeLintFinding[]>([
      { rule: 'sideEffect', severity: 'warning', line: 1, column: 1, endLine: 1, endColumn: 11 },
    ]);
    expect(found('Notification::send($users, new Invoice);')).toEqual(['sideEffect@1:1-1:19']);
    expect(found('$user->notify(new Invoice);')).toEqual(['sideEffect@1:8-1:14']);
    expect(found('dispatch(new SendMail);')).toEqual(['sideEffect@1:1-1:9']);
    expect(found('SendMail::dispatch($user);')).toEqual(['sideEffect@1:1-1:19']);
    expect(found('Event::dispatch(new Registered($user));')).toEqual(['sideEffect@1:1-1:16']);
    expect(found('$bus->dispatch($job);')).toEqual(['sideEffect@1:7-1:15']);
    expect(rules("Bus::chain([]); Queue::push($job); Http::post('https://example.com');")).toEqual([
      'sideEffect',
      'sideEffect',
      'sideEffect',
    ]);
    expect(found('event(new Registered($user));')).toEqual(['sideEffect@1:1-1:6']);
    expect(found('Event::fake(); Event::listen(Registered::class, fn () => 1);')).toEqual([]);
  });

  it('sideEffect: file writes, through unlink, file_put_contents, Storage and File', () => {
    expect(rules("unlink('/tmp/x'); file_put_contents('/tmp/x', 'y');")).toEqual([
      'sideEffect',
      'sideEffect',
    ]);
    expect(found("Storage::put('a.txt', 'x');")).toEqual(['sideEffect@1:1-1:13']);
    expect(found("Storage::disk('s3')->delete('a.txt');")).toEqual(['sideEffect@1:1-1:28']);
    expect(rules("Storage::drive('local')->put('a', 'b'); File::delete('x'); File::put('a', 'b');")).toEqual([
      'sideEffect',
      'sideEffect',
      'sideEffect',
    ]);
    expect(
      found("Storage::get('a'); Storage::disk('s3')->get('x'); Storage::disk('s3'); File::exists('x');"),
    ).toEqual([]);
  });

  it('sideEffect: cache writes, and every Redis call', () => {
    expect(found("Cache::put('k', 1);")).toEqual(['sideEffect@1:1-1:11']);
    expect(found("Cache::store('redis')->forget('k');")).toEqual(['sideEffect@1:1-1:30']);
    expect(
      rules("Cache::driver('file')->flush(); Cache::forever('k', 1); Cache::remember('k', 1, fn () => 1);"),
    ).toEqual(['sideEffect', 'sideEffect', 'sideEffect']);
    expect(found("Cache::get('k'); Cache::has('k'); Cache::store('redis')->get('k');")).toEqual([]);
    expect(found("Redis::get('k');")).toEqual(['sideEffect@1:1-1:11']);
    expect(found("Redis::connection('cache')->set('k', 1);")).toEqual(['sideEffect@1:1-1:32']);
    expect(found("Redis::connection('cache');")).toEqual(['sideEffect@1:1-1:18']);
  });

  it('gives each occurrence one finding, from the first rule that matches', () => {
    expect(rules("Artisan::call('migrate:fresh');")).toEqual(['migrate']);
    expect(rules('SendMail::dispatch(); Event::dispatch($e); dispatch($job);')).toEqual([
      'sideEffect',
      'sideEffect',
      'sideEffect',
    ]);
    expect(rules('DB::truncate();')).toEqual(['truncate']);
  });

  it('compares function, method and class names case-insensitively', () => {
    expect(found("db::STATEMENT('x');")).toEqual(['rawStatement@1:1-1:14']);
    expect(found('user::Truncate();')).toEqual(['truncate@1:1-1:15']);
    expect(rules("EXEC('ls'); $c->ROLLBACK(); SCHEMA::DROP('x'); new pdo($dsn);")).toEqual([
      'shell',
      'transactionControl',
      'schema',
      'rawStatement',
    ]);
  });

  it('sorts the findings by position', () => {
    expect(found("exec('a'); User::truncate();\nDB::commit();")).toEqual([
      'shell@1:1-1:5',
      'truncate@1:12-1:26',
      'transactionControl@2:1-2:11',
    ]);
  });
});

describe('lint: what it ignores', () => {
  it('flags nothing inside comments', () => {
    const code = [
      '// User::truncate();',
      "# DB::statement('x');",
      "/* exec('ls'); */",
      "/**\n * Schema::drop('x');\n */",
      "$a = 1; // Artisan::call('migrate:fresh');",
    ].join('\n');
    expect(found(code)).toEqual([]);
  });

  it('flags nothing inside quoted strings', () => {
    expect(found("$a = 'User::truncate()'; $b = 'it\\'s exec(\"ls\")';")).toEqual([]);
    expect(found('$b = "DB::statement(\'x\') {$c} exec(\'ls\') \\"Mail::fake()\\"";')).toEqual([]);
    expect(found('$c = "{$a["k"]} User::truncate() ${b} `ls`"; DB::commit();')).toEqual([
      'transactionControl@1:46-1:56',
    ]);
  });

  it('flags nothing inside heredoc and nowdoc, and lints the code after them', () => {
    const code = [
      '$a = <<<EOT',
      'User::truncate();',
      'EOT;',
      "$b = <<<'EOT'",
      "exec('ls');",
      'EOT;',
      '$c = <<<"SQL"',
      "    Schema::drop('x');",
      '    SQL;',
      '$d = <<<EOT',
      "EOTX exec('ls')",
      'EOT;',
      'User::forceDelete();',
    ].join('\n');
    expect(found(code)).toEqual(['forceDelete@13:1-13:18']);
  });

  it('reads #[ as an attribute, not a comment', () => {
    expect(found('#[\\Attribute] class A {} User::truncate();')).toEqual(['truncate@1:26-1:40']);
    expect(found("#[Attr]\nfunction f() {}\nexec('ls');")).toEqual(['shell@3:1-3:5']);
    expect(found("#[Event('created'), Exec]\nclass A {}")).toEqual([]);
  });

  it('skips inline HTML after ?> and lints the code after the next <?php', () => {
    const code =
      "<?php exec('a'); ?>\n<p>User::truncate();</p>\n<?php DB::commit();\n?>tail <?= exec('b') ?>";
    expect(found(code)).toEqual(['shell@1:7-1:11', 'transactionControl@3:7-3:17', 'shell@4:12-4:16']);
    expect(found("// note ?> exec('x') <?php DB::commit();")).toEqual(['transactionControl@1:28-1:38']);
  });

  it('reads a leading <?php after whitespace as the open tag', () => {
    expect(found('\n  <?php\nUser::truncate();')).toEqual(['truncate@3:1-3:15']);
  });
});

describe('lint: positions', () => {
  const code = [
    '<?php',
    '',
    '$users = User::query()',
    '    ->where("a\r\nb", 1)',
    '    ->forceDelete();',
    '/* a',
    '   b */ exec(<<<EOT',
    '  x',
    '  EOT);',
    '$x->notify($n);',
  ].join('\n');

  it('are 1-based lines and columns', () => {
    expect(found(code)).toEqual(['forceDelete@6:7-6:18', 'shell@8:9-8:13', 'sideEffect@11:5-11:11']);
  });

  it('are the same with CRLF and lone CR line ends', () => {
    const lf = code.replaceAll('\r\n', '\n');
    expect(found(lf.replaceAll('\n', '\r\n'))).toEqual(found(lf));
    expect(found(lf.replaceAll('\n', '\r'))).toEqual(found(lf));
    expect(found(lf)).toEqual(['forceDelete@6:7-6:18', 'shell@8:9-8:13', 'sideEffect@11:5-11:11']);
  });

  it('count UTF-16 code units in columns', () => {
    expect(found("$a = 'é😀'; exec('x');")).toEqual(['shell@1:13-1:17']);
  });
});

describe('lexPhp', () => {
  const significant = (code: string) =>
    lexPhp(code)
      .filter((t) => t.kind !== 'whitespace')
      .map((t) => [t.kind, t.text]);

  it('lexes names with namespace separators, variables, operators, comments and attributes', () => {
    expect(significant('<?php \\App\\User::find($id)?->name; # c\n#[A] 1.5e3 `x` "y" \'z\'')).toEqual([
      ['openTag', '<?php'],
      ['name', '\\App\\User'],
      ['operator', '::'],
      ['name', 'find'],
      ['operator', '('],
      ['variable', '$id'],
      ['operator', ')'],
      ['operator', '?->'],
      ['name', 'name'],
      ['operator', ';'],
      ['comment', '# c'],
      ['attribute', '#['],
      ['name', 'A'],
      ['operator', ']'],
      ['number', '1.5e3'],
      ['backtick', '`x`'],
      ['string', '"y"'],
      ['string', "'z'"],
    ]);
  });

  it('lexes a close tag, inline HTML and the next open tag', () => {
    expect(significant('$a; ?>\n<b>$x</b><?php $b')).toEqual([
      ['variable', '$a'],
      ['operator', ';'],
      ['closeTag', '?>'],
      ['inlineHtml', '\n<b>$x</b>'],
      ['openTag', '<?php'],
      ['variable', '$b'],
    ]);
  });

  it('gives multi-line tokens their end position', () => {
    const [comment, , name] = lexPhp('/* a\nbc */ x');
    expect(comment).toMatchObject({ kind: 'comment', line: 1, column: 1, endLine: 2, endColumn: 6 });
    expect(name).toMatchObject({ kind: 'name', text: 'x', line: 2, column: 7, endLine: 2, endColumn: 8 });
  });

  it('runs an unterminated string, comment or heredoc to the end of the code', () => {
    expect(significant("$a = 'oops; User::truncate();")).toEqual([
      ['variable', '$a'],
      ['operator', '='],
      ['string', "'oops; User::truncate();"],
    ]);
    expect(found('/* exec("x");')).toEqual([]);
    expect(found('$a = "{$b[\'c\'] exec("x");')).toEqual([]);
    expect(found('$a = <<<EOT\nexec("x");')).toEqual([]);
    expect(found('`ls; exec("x");')).toEqual(['shell@1:1-1:16']);
  });

  it('never throws, and its tokens give back the code', () => {
    const fragments = [
      "'",
      '"',
      '`',
      '/*',
      '*/',
      '//',
      '#',
      '#[',
      '<<<',
      "<<<'A'\n",
      '<<<"A"\n',
      '<<<A\n',
      'A;',
      '{$',
      '${',
      '}',
      '\\',
      '$',
      '?>',
      '<?php ',
      '<?=',
      '\r\n',
      '\r',
      '\n',
      '0x',
      '1e',
      '.5',
      'exec(',
      'User::truncate(',
      '->',
      '?->',
      '::',
      ' ',
      'é',
      '😀',
    ];
    const code = fc.oneof(
      fc.string(),
      fc.array(fc.constantFrom(...fragments), { maxLength: 30 }).map((parts) => parts.join('')),
    );
    fc.assert(
      fc.property(code, (text) => {
        const tokens = lexPhp(text);
        expect(tokens.map((t) => t.text).join('')).toBe(text);
        expect(() => lint(text)).not.toThrow();
      }),
      { numRuns: 500 },
    );
  });
});

describe('lint: speed', () => {
  // The budget is 100 ms, which an idle machine keeps with room to spare; the full unit run's load (two workers beside
  // the other packages' runs, a load average near 25 on 8 cores) took the best of ten to 154 ms (fix-dev-unit-1028), so
  // the run allows 250. A real regression is several times slower, not 2.5.
  it('lints 1 MiB of code in under 100 ms (250 under load)', () => {
    const chunk = [
      "$users = User::query()->where('active', true)->get(); // the active users",
      '/** A doc comment with User::truncate() in it. */',
      'foreach ($users as $user) { $user->notify(new Invoice($user->id, "total {$user->total}")); }',
      "DB::statement('update users set seen = 1'); # raw",
      '$report = <<<EOT\n  Report for {$user->name}\n  EOT;',
      "echo json_encode(['a' => 1, 'b' => [2, 3.5]]);",
      '',
    ].join('\n');
    const code = chunk.repeat(Math.ceil(1_048_576 / chunk.length)).slice(0, 1_048_576);
    expect(lint(code).length).toBeGreaterThan(1000); // warm up
    let best = Infinity;
    // The best of ten runs: a busy machine slows some of them down.
    for (let run = 0; run < 10; run++) {
      const started = performance.now();
      lint(code);
      best = Math.min(best, performance.now() - started);
    }
    expect(best).toBeLessThan(250);
  });
});
