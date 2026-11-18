import type { DeployBinding, DeployCommit, DeployPendingMigration, DeployStatement } from '@suite/contracts';
import { classify } from '@suite/sql-tools';

import { sqlDialect, type MockEngine } from '#mock-core/fixtures/engines';
import { hashString } from '#mock-core/runtime/random';
import type { MockState } from '#mock-core/runtime/state';

// What the fake Servers answer (deploy applet design §3.4–§3.5): the same commits for the same branch every time, two
// pending migrations (one of them destructive) and the output each step prints. Nothing here is a secret.

/** Who deploys from this machine: its git user.name in the core (D12). */
export const DEPLOY_USER = 'dev';

/** A teammate whose deploys the fixture Servers' history shows. */
export const TEAMMATE = 'sam';

const FULL_SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
export const isSha = (ref: string): boolean => FULL_SHA.test(ref);

/** A full SHA-1 made from `seed`: the same seed, the same SHA. */
export function fakeSha(seed: string): string {
  let sha = '';
  for (let index = 0; sha.length < 40; index++)
    sha += hashString(`${seed}#${index}`).toString(16).padStart(8, '0');
  return sha.slice(0, 40);
}

const SUBJECTS = [
  'Show the shipping date on order pages',
  'Drop the legacy sessions table',
  'Fix VAT rounding on invoices',
  'Add free shipping over 50',
  'Queue order confirmation mails',
  'Bump Laravel to 11.31',
  'Cache the product menu',
  'Add shipped_at to orders',
  'Start the shop',
];
const AUTHORS = ['Sam Rivera', 'Kim Patel', 'Dev'];
const HOUR = 3_600_000;

/** The ref's commits, newest first, an hour apart before `now`; a SHA is one pinned commit. */
export function branchCommits(ref: string, now: number): DeployCommit[] {
  if (isSha(ref))
    return [
      { sha: ref, subject: 'Pinned commit', author: AUTHORS[0]!, at: new Date(now - HOUR).toISOString() },
    ];
  return SUBJECTS.map((subject, index) => ({
    sha: fakeSha(`${ref}:${SUBJECTS.length - index}`),
    subject,
    author: AUTHORS[index % AUTHORS.length]!,
    at: new Date(now - (index + 1) * HOUR).toISOString(),
  }));
}

/** The commit with this SHA on `branch`, when the canned history has it. */
export function commitOn(branch: string | null, sha: string, now: number): DeployCommit | null {
  return branchCommits(branch ?? 'main', now).find((commit) => commit.sha === sha) ?? null;
}

interface CannedMigration {
  name: string;
  subject: string; // the canned commit that adds it
  statements: { sql: string; bindings: DeployBinding[] }[];
}

/** Every migration the fake app has, oldest first. */
export const CANNED_MIGRATIONS: readonly CannedMigration[] = [
  {
    name: '2026_10_14_101500_add_shipped_at_to_orders',
    subject: 'Add shipped_at to orders',
    statements: [
      { sql: 'alter table orders add shipped_at timestamp null', bindings: [] },
      { sql: 'insert into shipping_rules (region, free_over) values (?, ?)', bindings: ['eu', 5000] },
    ],
  },
  {
    name: '2026_10_19_084200_drop_legacy_sessions_table',
    subject: 'Drop the legacy sessions table',
    statements: [{ sql: 'drop table legacy_sessions', bindings: [] }],
  },
];

const DRIVER_ENGINES: Readonly<Record<string, MockEngine>> = {
  pgsql: 'postgres',
  mysql: 'mysql',
  mariadb: 'mariadb',
  sqlite: 'sqlite',
};
const ENGINE_DRIVERS: Readonly<Record<string, string>> = {
  postgres: 'pgsql',
  mysql: 'mysql',
  mariadb: 'mariadb',
  sqlite: 'sqlite',
};

/** Laravel's driver for the environment's linked database connection; mysql without one. */
export function driverFor(mock: MockState, projectId: string, environmentKey: string): string {
  const link = mock.projectLinks.find(
    (l) =>
      l.projectId === projectId &&
      l.environmentKey === environmentKey &&
      l.applet === 'database' &&
      l.kind === 'connection',
  );
  const engine = link && mock.connections.get(link.targetId)?.engine;
  return (engine && ENGINE_DRIVERS[engine]) ?? 'mysql';
}

/** The migrations' statements, flagged by the database applet's classifier for the driver's engine. */
export function previewMigrations(names: readonly string[], driver: string) {
  const dialect = sqlDialect(DRIVER_ENGINES[driver] ?? 'mysql');
  return CANNED_MIGRATIONS.filter((m) => names.includes(m.name)).map((migration) => ({
    name: migration.name,
    statements: migration.statements.map((statement): DeployStatement => ({
      sql: statement.sql,
      bindings: [...statement.bindings],
      flags: classify(statement.sql, dialect).reasons,
    })),
  }));
}

/** The migrations a canned commit adds, destructive when the classifier flags a statement, as the plan warns. */
export function commitMigrations(subject: string, driver: string): DeployPendingMigration[] {
  const names = CANNED_MIGRATIONS.filter((m) => m.subject === subject).map((m) => m.name);
  return previewMigrations(names, driver).map(({ name, statements }) => ({
    name,
    destructive: statements.some((statement) => statement.flags.length > 0),
  }));
}

/** What a recipe line prints after its `$ command` line. */
export function commandOutput(command: string): string {
  if (command.includes('composer install'))
    return 'Installing dependencies from lock file\nGenerating optimized autoload files\n';
  if (command.includes('npm'))
    return 'added 312 packages in 6s\nvite v5.4.10 building for production...\n✓ built in 2.31s\n';
  if (command.includes('artisan optimize'))
    return '   INFO  Caching framework bootstrap, configuration, and metadata.\n';
  if (command.includes('queue:restart')) return '   INFO  Broadcasting queue restart signal.\n';
  if (command.includes('migrate')) return '   INFO  Running migrations.\n';
  return 'done\n';
}

/** The last lines of a build line that failed. */
export const FAILED_BUILD_TAIL =
  'npm ERR! code ELIFECYCLE\nnpm ERR! errno 1\nnpm ERR! shop@ build: `vite build`\n';
