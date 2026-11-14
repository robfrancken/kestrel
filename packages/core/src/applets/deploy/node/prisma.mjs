// The deploy applet's migration preview for Prisma (2.66.0; deploy applet design §3.5). Piped to `node` in a new
// release as an ES module (`node --input-type=module -`), before anything live changes. Prisma's migrations are SQL
// files that `prisma migrate deploy` runs as they are, so the preview is exact: it asks the release's own Prisma CLI which migrations the database hasn't applied
// (`prisma migrate status`, which reads `_prisma_migrations` and changes nothing), and sends each one's
// `migration.sql` whole; the core splits it into statements. It prints one `migrations` event, framed with the run's
// marker (argv), and always exits 0: a failed preview is reported in the event, and the deploy can still go on. No
// dependencies beyond Node and the app's own Prisma CLI, which runs with its update check and telemetry off.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const marker = process.argv[2] || '';
// The longest event line the core reads whole (DEPLOY_EVENT_LINE_MAX_BYTES), as pretend.php has it.
const maxBytes = Math.max(1024, Number.parseInt(process.argv[3] || '', 10) || 4 * 1024 * 1024);
/** The datasource providers, as the SQL classifier's engines. */
const ENGINES = {
  postgresql: 'pgsql',
  postgres: 'pgsql',
  cockroachdb: 'pgsql',
  mysql: 'mysql',
  sqlite: 'sqlite',
  sqlserver: 'sqlsrv',
};
/** A migration's folder name, as Prisma makes them: a timestamp, an underscore and a name. */
const MIGRATION = /^\d{14}_[A-Za-z0-9_-]{1,200}$/;

function emit(event) {
  const line = (body) => `\x1e${marker}\x1f${JSON.stringify({ type: 'migrations', ...body })}\n`;
  let text = line(event);
  if (Buffer.byteLength(text) > maxBytes)
    text = line({
      driver: event.driver,
      pending: [],
      tableMissing: event.tableMissing,
      error: `The migration preview is larger than ${Math.floor(maxBytes / 1024)} KiB, so it is not shown.`,
    });
  process.stdout.write(text);
}

const failed = (driver, message) => emit({ driver, pending: [], tableMissing: false, error: message });

/** The schema's path: package.json's `prisma.schema` when it stays inside the release, else Prisma's default. */
function schemaPath() {
  try {
    const schema = JSON.parse(fs.readFileSync('package.json', 'utf8'))?.prisma?.schema;
    const inside =
      typeof schema === 'string' && !path.isAbsolute(schema) && !schema.split(/[\\/]/).includes('..');
    if (inside && schema !== '') return schema;
  } catch {
    // No package.json, or not JSON: the default.
  }
  return 'prisma/schema.prisma';
}

function preview() {
  const schema = schemaPath();
  let text;
  try {
    text = fs.readFileSync(schema, 'utf8');
  } catch {
    return failed(null, `The release has no ${schema} to read the migrations from.`);
  }
  const provider = /datasource\s+\w+\s*\{[^}]*?\bprovider\s*=\s*"(\w+)"/s.exec(text)?.[1] ?? '';
  const driver = ENGINES[provider] ?? null;
  const folder = path.join(path.dirname(schema), 'migrations');
  let migrations;
  try {
    migrations = fs
      .readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && MIGRATION.test(entry.name))
      .map((entry) => entry.name)
      .filter((name) => fs.existsSync(path.join(folder, name, 'migration.sql')))
      .sort();
  } catch {
    return emit({ driver, pending: [], tableMissing: false, error: null });
  }
  const bin = path.join('node_modules', '.bin', 'prisma');
  if (!fs.existsSync(bin))
    return failed(driver, 'The release has no node_modules/.bin/prisma to read the migrations’ status with.');
  const status = spawnSync(bin, ['migrate', 'status', '--schema', schema], {
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 1024 * 1024,
    env: { ...process.env, CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1', NO_COLOR: '1' },
  });
  const lines = `${status.stdout ?? ''}\n${status.stderr ?? ''}`.split('\n').map((line) => line.trim());
  const known = new Set(migrations);
  let names = null;
  let tableMissing = false;
  const listed = lines.findIndex((line) => /not yet been applied/.test(line));
  if (listed !== -1) names = lines.slice(listed + 1).filter((line) => known.has(line));
  else if (lines.some((line) => /not managed by Prisma Migrate/.test(line))) {
    tableMissing = true;
    names = migrations;
  } else if (lines.some((line) => /Database schema is up to date/.test(line))) names = [];
  if (names === null) {
    const last =
      lines.filter((line) => line !== '').at(-1) ?? `prisma migrate status exited with ${status.status}.`;
    return failed(driver, last.slice(0, 500));
  }
  const pending = migrations
    .filter((name) => names.includes(name))
    .map((name) => ({
      name,
      statements: [{ sql: fs.readFileSync(path.join(folder, name, 'migration.sql'), 'utf8'), bindings: [] }],
    }));
  emit({ driver, pending, tableMissing, error: null });
}

try {
  preview();
} catch (error) {
  failed(
    null,
    `${error?.name ?? 'Error'}: ${String(error?.message ?? error)
      .split('\n')[0]
      .slice(0, 500)}`,
  );
}
process.exitCode = 0;
