// format 'laravel' (WP 5.12 §2.4, Q4): the script as an anonymous Laravel migration. up() runs each statement with
// DB::unprepared, not DB::statement, because PDO reads `?` as a placeholder and Postgres JSON operators contain it.
// Each statement sits in a nowdoc, byte for byte, closed by a terminator none of its lines starts with. down() is
// empty: a diff migration only goes forward.

const IDENTIFIER_CHAR = /[A-Za-z0-9_\u0080-\uffff]/;

/** Where PHP ends a line inside a nowdoc: \r\n, \n or a lone \r. */
const LINE_BREAK = /\r\n|\r|\n/;

/**
 * `SQL`, or `SQL_1`, `SQL_2`… when a line of `sql` would close the nowdoc early. With PHP 7.3's flexible syntax a line
 * closes it when, after spaces and tabs, it starts with the terminator and no identifier character follows.
 */
function terminator(sql: string): string {
  const lines = sql.split(LINE_BREAK);
  for (let n = 0; ; n++) {
    const word = n === 0 ? 'SQL' : `SQL_${n}`;
    const closes = (line: string): boolean => {
      const text = line.replace(/^[ \t]+/, '');
      return text.startsWith(word) && !IDENTIFIER_CHAR.test(text.charAt(word.length));
    };
    if (!lines.some(closes)) return word;
  }
}

/** `ownTransactionControl`: the statements bring their own (a SQLite rebuild), so Laravel must not add one. */
export function laravelMigration(statements: readonly string[], ownTransactionControl: boolean): string {
  const calls = statements.map((sql) => {
    const end = terminator(sql);
    return `        DB::unprepared(<<<'${end}'\n${sql}\n${end});`;
  });
  return [
    '<?php',
    '',
    'use Illuminate\\Database\\Migrations\\Migration;',
    'use Illuminate\\Support\\Facades\\DB;',
    '',
    'return new class extends Migration',
    '{',
    ...(ownTransactionControl ? ['    public $withinTransaction = false;', ''] : []),
    '    public function up(): void',
    '    {',
    ...calls,
    '    }',
    '',
    '    public function down(): void',
    '    {',
    '        // A schema diff migration only goes forward.',
    '    }',
    '};',
    '',
  ].join('\n');
}
