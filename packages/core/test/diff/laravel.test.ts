import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { laravelMigration } from '#core/diff/laravel';
import { usablePhp } from '../code/php';

// format 'laravel' (WP 5.12 §2.4, Q4): an anonymous migration whose up() runs each statement byte for byte with
// DB::unprepared in a nowdoc, and whose down() is empty.

// The local php that can run a script, never a wrapper by name (Lerd's starts a container): see usablePhp.
const php = usablePhp();

describe('laravelMigration', () => {
  const statements = ['CREATE TABLE "audit" (id int)', "SELECT data ? 'key' FROM docs"];

  it('runs each statement with DB::unprepared in a nowdoc, and goes forward only', () => {
    const text = laravelMigration(statements, false);
    expect(text).toContain('return new class extends Migration');
    expect(text).toContain(`DB::unprepared(<<<'SQL'\nCREATE TABLE "audit" (id int)\nSQL);`);
    expect(text).toContain(`DB::unprepared(<<<'SQL'\nSELECT data ? 'key' FROM docs\nSQL);`);
    expect(text).toMatch(/public function down\(\): void\s*\{\s*\/\/[^\n]*\n\s*\}/);
    expect(text).not.toContain('withinTransaction');
  });

  it('picks a terminator no line of the statement starts with', () => {
    const text = laravelMigration(['CREATE FUNCTION f() AS $$\nSQL\n  SQL_1 x\n$$ LANGUAGE sql'], false);
    expect(text).toContain(`<<<'SQL_2'\n`);
    expect(text).toContain('\nSQL_2);');
  });

  // PHP ends a nowdoc line at \n, \r\n or a lone \r, and lets spaces and tabs indent the closing terminator.
  const TRICKY = [
    'SELECT 1 -- note\rSQL tail',
    'SELECT 1\r\nSQL\r\nSELECT 2',
    'SELECT 1\nSQL',
    'SELECT 1\n\t SQL;',
  ];

  it('closes no nowdoc early on \\r, \\r\\n, an indented line or a line that is the terminator', () => {
    for (const sql of TRICKY)
      expect(laravelMigration([sql], false), JSON.stringify(sql)).toContain(`<<<'SQL_1'\n${sql}\nSQL_1);`);
  });

  it('runs outside Laravel’s transaction when the script brings its own', () => {
    expect(laravelMigration(statements, true)).toContain('public $withinTransaction = false;');
  });

  it.skipIf(php === null)('is valid PHP', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'suite-laravel-'));
    try {
      const file = path.join(dir, 'migration.php');
      writeFileSync(
        file,
        laravelMigration([...statements, 'SELECT 1\nSQL\nSELECT 2', ...TRICKY, 'SELECT 1\n\fSQL x'], true),
      );
      expect(execFileSync(php!, ['-l', file], { encoding: 'utf8' })).toContain('No syntax errors');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
