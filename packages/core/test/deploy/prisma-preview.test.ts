import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import { StageStreamParser } from '#core/applets/deploy/runner/stream';
import type { StageEvent, StageMigrations } from '#core/applets/deploy/runner/types';

// Migration previews beyond Laravel (2.66.0; deploy spec §3.5): Prisma's. The helper is piped to `node` as an ES
// module in a new release, as the prepare stage pipes it there. Here the release is a folder with a schema, its migrations and a fake
// `prisma` binary that answers `migrate status` as the test says.

const helper = readFileSync(
  fileURLToPath(new URL('../../src/applets/deploy/node/prisma.mjs', import.meta.url)),
  'utf8',
);
const MARKER = '00112233445566778899aabbccddeeff';
const INIT = 'CREATE TABLE "posts" ("id" SERIAL NOT NULL, "title" TEXT NOT NULL);\n';
const COUPONS =
  '-- CreateTable\nCREATE TABLE "coupons" ("id" SERIAL NOT NULL);\n\n-- DropColumn\nALTER TABLE "posts" DROP COLUMN "title";\n';
const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A release with Prisma's schema (`provider`), two migrations, and a fake prisma CLI answering `status` with `code`. */
function release(options: {
  provider?: string;
  status?: string;
  code?: number;
  prisma?: boolean;
  schema?: string;
}) {
  const root = mkdtempSync(join(tmpdir(), 'suite-prisma-preview-'));
  roots.push(root);
  const schema = options.schema ?? 'prisma/schema.prisma';
  const folder = join(root, schema, '..');
  mkdirSync(join(folder, 'migrations', '20261101000000_init'), { recursive: true });
  mkdirSync(join(folder, 'migrations', '20261114093000_add_coupons'), { recursive: true });
  writeFileSync(join(folder, 'migrations', '20261101000000_init', 'migration.sql'), INIT);
  writeFileSync(join(folder, 'migrations', '20261114093000_add_coupons', 'migration.sql'), COUPONS);
  writeFileSync(join(folder, 'migrations', 'migration_lock.toml'), 'provider = "postgresql"\n');
  writeFileSync(
    join(root, schema),
    `generator client {\n  provider = "prisma-client-js"\n}\n\ndatasource db {\n  provider = "${options.provider ?? 'postgresql'}"\n  url      = env("DATABASE_URL")\n}\n`,
  );
  if (schema !== 'prisma/schema.prisma')
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'shop', prisma: { schema } }));
  if (options.prisma !== false) {
    mkdirSync(join(root, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(root, 'status.out'), options.status ?? '');
    const bin = join(root, 'node_modules', '.bin', 'prisma');
    writeFileSync(
      bin,
      `#!/bin/sh\nprintf '%s\\n' "$*" > args.out\nenv > env.out\ncat status.out\nexit ${options.code ?? 0}\n`,
    );
    chmodSync(bin, 0o755);
  }
  return root;
}

function preview(root: string, maxBytes?: number): StageMigrations & { output: string } {
  const run = spawnSync(
    process.execPath,
    ['--input-type=module', '-', MARKER, ...(maxBytes === undefined ? [] : [String(maxBytes)])],
    {
      cwd: root,
      input: helper,
      encoding: 'utf8',
      timeout: 60_000,
    },
  );
  expect(run.status, run.stderr).toBe(0);
  const parser = new StageStreamParser(MARKER);
  const events: StageEvent[] = [...parser.push(Buffer.from(run.stdout)), ...parser.end()];
  const found = events.filter((event) => event.type === 'migrations');
  expect(found, run.stdout + run.stderr).toHaveLength(1);
  const { driver, pending, tableMissing, error } = found[0] as Extract<StageEvent, { type: 'migrations' }>;
  return { driver, pending, tableMissing, error, output: run.stdout };
}

const PENDING = [
  'Prisma schema loaded from prisma/schema.prisma',
  'Datasource "db": PostgreSQL database "shop", schema "public" at "db:5432"',
  '',
  '2 migrations found in prisma/migrations',
  'Following migration have not yet been applied:',
  '20261114093000_add_coupons',
  '',
  'To apply migrations in development run prisma migrate dev.',
  'To apply migrations in production run prisma migrate deploy.',
].join('\n');

describe('the Prisma migration preview', () => {
  it('lists the migrations not yet applied, each as Prisma will run it, and asks only for the status', () => {
    const root = release({ status: PENDING, code: 1 });
    expect(preview(root)).toMatchObject({
      driver: 'pgsql',
      pending: [{ name: '20261114093000_add_coupons', statements: [{ sql: COUPONS, bindings: [] }] }],
      tableMissing: false,
      error: null,
    });
    expect(readFileSync(join(root, 'args.out'), 'utf8')).toBe(
      'migrate status --schema prisma/schema.prisma\n',
    );
    // No update check or telemetry from the server.
    const env = readFileSync(join(root, 'env.out'), 'utf8');
    expect(env).toContain('CHECKPOINT_DISABLE=1');
    expect(env).toContain('PRISMA_HIDE_UPDATE_MESSAGE=1');
  });

  it('reports nothing pending when the database is up to date', () => {
    const root = release({
      status: '2 migrations found in prisma/migrations\n\nDatabase schema is up to date!\n',
    });
    expect(preview(root)).toMatchObject({ driver: 'pgsql', pending: [], tableMissing: false, error: null });
  });

  it('counts every migration as pending when the database has no _prisma_migrations table', () => {
    const root = release({
      status:
        '2 migrations found in prisma/migrations\nThe current database is not managed by Prisma Migrate.\n',
      code: 1,
    });
    const result = preview(root);
    expect(result.tableMissing).toBe(true);
    expect(result.pending.map((migration) => migration.name)).toEqual([
      '20261101000000_init',
      '20261114093000_add_coupons',
    ]);
  });

  it('takes only names that are migrations in the release', () => {
    const root = release({
      status: PENDING.replace('20261114093000_add_coupons', '20990101000000_elsewhere'),
      code: 1,
    });
    expect(preview(root).pending).toEqual([]);
  });

  it.each([
    ['mysql', 'mysql'],
    ['sqlite', 'sqlite'],
    ['sqlserver', 'sqlsrv'],
    ['cockroachdb', 'pgsql'],
    ['mongodb', null],
  ])('names the %s datasource as the %s engine', (provider, driver) => {
    expect(preview(release({ provider, status: PENDING, code: 1 })).driver).toBe(driver);
  });

  it('reads the schema where package.json says', () => {
    const root = release({ schema: 'db/schema.prisma', status: PENDING, code: 1 });
    expect(preview(root).pending.map((migration) => migration.name)).toEqual(['20261114093000_add_coupons']);
    expect(readFileSync(join(root, 'args.out'), 'utf8')).toBe('migrate status --schema db/schema.prisma\n');
  });

  it('reads no schema outside the release, whatever package.json says', () => {
    for (const schema of ['/etc/app/schema.prisma', '../other/prisma/schema.prisma']) {
      const root = release({ status: PENDING, code: 1 });
      writeFileSync(join(root, 'package.json'), JSON.stringify({ prisma: { schema } }));
      preview(root);
      expect(readFileSync(join(root, 'args.out'), 'utf8')).toBe(
        'migrate status --schema prisma/schema.prisma\n',
      );
    }
  });

  it('fails as a preview, never the deploy, without the CLI or when the status can’t be read', () => {
    expect(preview(release({ prisma: false })).error).toBe(
      'The release has no node_modules/.bin/prisma to read the migrations’ status with.',
    );
    const unreachable = preview(
      release({ status: "Error: P1001: Can't reach database server at `db:5432`\n", code: 1 }),
    );
    expect(unreachable).toMatchObject({ driver: 'pgsql', pending: [] });
    expect(unreachable.error).toBe("Error: P1001: Can't reach database server at `db:5432`");
  });

  it('reports a preview too large for one event line as an error', () => {
    const root = release({ status: PENDING, code: 1 });
    writeFileSync(
      join(root, 'prisma', 'migrations', '20261114093000_add_coupons', 'migration.sql'),
      `-- ${'x'.repeat(2048)}\n${COUPONS}`,
    );
    const result = preview(root, 1024);
    expect(result.pending).toEqual([]);
    expect(result.error).toBe('The migration preview is larger than 1 KiB, so it is not shown.');
  });
});
