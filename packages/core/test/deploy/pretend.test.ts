import { execFileSync, spawnSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { previewHelper } from '#core/applets/deploy/runner/script';
import { StageStreamParser } from '#core/applets/deploy/runner/stream';
import type { StageEvent, StageMigrations } from '#core/applets/deploy/runner/types';
import { fixtureCopy, hasPhp, NO_PHP_NOTICE, removeFixtureCopies } from '../code/php';

// Deploy applet design §3.5: the migration preview, piped to the local php in a copy of the code applet's fixture
// Laravel app (SQLite), as the prepare stage pipes it to php in a new release.

/** pretend.php after the PHP previews' shared start, as the stage writes them into the run folder. */
const helper = previewHelper('laravel').text;
/** Installs and seeds the Laravel fixture that fixtureCopy() copies; this file may run before the code applet's suites. */
const SETUP = fileURLToPath(new URL('../code/fixtures/setup.mjs', import.meta.url));
const MARKER = '00112233445566778899aabbccddeeff';
const phpPresent = hasPhp();
if (!phpPresent) console.warn(`pretend.test.ts: ${NO_PHP_NOTICE}: the migration preview tests are skipped`);

afterAll(() => removeFixtureCopies());

function pretend(root: string, maxBytes?: number): StageMigrations & { output: string } {
  const args = maxBytes === undefined ? [] : [String(maxBytes)];
  const run = spawnSync('php', ['-d', 'display_errors=stderr', '--', MARKER, ...args], {
    cwd: root,
    input: helper,
    encoding: 'utf8',
    timeout: 60_000,
  });
  expect(run.status, run.stderr).toBe(0);
  const parser = new StageStreamParser(MARKER);
  const events: StageEvent[] = [...parser.push(Buffer.from(run.stdout)), ...parser.end()];
  const found = events.filter((event) => event.type === 'migrations');
  expect(found, run.stdout + run.stderr).toHaveLength(1);
  const { driver, pending, tableMissing, error } = found[0] as Extract<StageEvent, { type: 'migrations' }>;
  return { driver, pending, tableMissing, error, output: run.stdout };
}

const MIGRATION = `<?php

use Illuminate\\Database\\Migrations\\Migration;
use Illuminate\\Database\\Schema\\Blueprint;
use Illuminate\\Support\\Facades\\DB;
use Illuminate\\Support\\Facades\\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('coupons', function (Blueprint $table) {
            $table->id();
            $table->string('code');
        });
        DB::table('coupons')->insert(['code' => 'WELCOME10']);
        Schema::table('posts', function (Blueprint $table) {
            $table->dropColumn('title');
        });
        DB::connection('second')->table('notes')->insert(['body' => 'from the default migration']);
    }
};
`;

const tables = (root: string, file: string): string =>
  spawnSync(
    'php',
    [
      '-r',
      `$p = new PDO('sqlite:' . $argv[1]); echo json_encode($p->query("select name from sqlite_master where type = 'table' order by name")->fetchAll(PDO::FETCH_COLUMN));`,
      join(root, 'database', file),
    ],
    { encoding: 'utf8' },
  ).stdout;

const count = (root: string, file: string, table: string): string =>
  spawnSync(
    'php',
    [
      '-r',
      `$p = new PDO('sqlite:' . $argv[1]); echo $p->query('select count(*) from ${table}')->fetchColumn();`,
      join(root, 'database', file),
    ],
    { encoding: 'utf8' },
  ).stdout;

describe.skipIf(!phpPresent)('the migration preview', () => {
  beforeAll(() => {
    execFileSync(process.execPath, [SETUP], { stdio: 'ignore' });
  }, 180_000);

  it('reports nothing pending when the database is up to date', async () => {
    const root = await fixtureCopy();
    const result = pretend(root);
    expect(result).toMatchObject({ driver: 'sqlite', pending: [], tableMissing: false, error: null });
  });

  it("captures a pending migration's SQL and bindings on every connection, and sends none of it", async () => {
    const root = await fixtureCopy();
    writeFileSync(join(root, 'database', 'migrations', '2026_10_19_000000_add_coupons.php'), MIGRATION);
    const before = { tables: tables(root, 'database.sqlite'), notes: count(root, 'second.sqlite', 'notes') };
    const result = pretend(root);
    expect(result.error).toBeNull();
    expect(result.pending.map((migration) => migration.name)).toEqual(['2026_10_19_000000_add_coupons']);
    const statements = result.pending[0]?.statements ?? [];
    expect(statements.some((s) => /create table "coupons"/i.test(s.sql))).toBe(true);
    expect(statements.find((s) => /insert into "coupons"/i.test(s.sql))?.bindings).toEqual(['WELCOME10']);
    expect(
      statements.some((s) => /drop column "title"|alter table "posts"|"__temp__posts"/i.test(s.sql)),
    ).toBe(true);
    expect(statements.find((s) => /insert into "notes"/i.test(s.sql))?.bindings).toEqual([
      'from the default migration',
    ]);
    // Nothing reached either database.
    expect(tables(root, 'database.sqlite')).toBe(before.tables);
    expect(count(root, 'second.sqlite', 'notes')).toBe(before.notes);
  });

  it('counts every migration as pending when the migrations table is missing', async () => {
    const root = await fixtureCopy();
    rmSync(join(root, 'database', 'database.sqlite'));
    writeFileSync(join(root, 'database', 'database.sqlite'), '');
    const result = pretend(root);
    expect(result.tableMissing).toBe(true);
    expect(result.pending.map((migration) => migration.name)).toEqual([
      '0001_01_01_000000_create_users_and_posts_tables',
      '0001_01_01_000001_create_notes_table_on_second',
    ]);
  });

  it('reports a migration that throws, and still exits 0', async () => {
    const root = await fixtureCopy();
    writeFileSync(
      join(root, 'database', 'migrations', '2026_10_19_000001_broken.php'),
      `<?php\nreturn new class extends Illuminate\\Database\\Migrations\\Migration {\n    public function up(): void { throw new RuntimeException("no coupons today\\nsecond line"); }\n};\n`,
    );
    const result = pretend(root);
    expect(result.pending).toEqual([]);
    expect(result.error).toBe('RuntimeException: no coupons today');
  });

  it('reports a release it cannot boot', async () => {
    const root = await fixtureCopy();
    rmSync(join(root, 'vendor'));
    expect(pretend(root).error).toBe('The release has no vendor/autoload.php or bootstrap/app.php to boot.');
  });

  it('reports a preview larger than the event line cap as an error, never as a cut event (review of #151)', async () => {
    const root = await fixtureCopy();
    const big = 'x'.repeat(8 * 1024);
    writeFileSync(
      join(root, 'database', 'migrations', '2026_10_21_000000_big_seed.php'),
      `<?php\nreturn new class extends Illuminate\\Database\\Migrations\\Migration {\n    public function up(): void { Illuminate\\Support\\Facades\\DB::table('users')->insert(['name' => '${big}']); }\n};\n`,
    );
    const capped = pretend(root, 4096);
    expect(capped).toMatchObject({ pending: [], driver: 'sqlite', tableMissing: false });
    expect(capped.error).toBe('The migration preview is larger than 4 KiB, so it is not shown.');
    // The same preview fits the real cap, binding and all.
    const whole = pretend(root);
    expect(whole.error).toBeNull();
    expect(whole.pending[0]?.statements[0]?.bindings).toEqual([big]);
  });
});
