import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { previewHelper } from '#core/applets/deploy/runner/script';
import { StageStreamParser } from '#core/applets/deploy/runner/stream';
import type { StageEvent, StageMigrations } from '#core/applets/deploy/runner/types';
import { hasPhp, NO_PHP_NOTICE } from '../code/php';

// Migration previews beyond Laravel (2.66.0; deploy spec §3.5): a Symfony app's Doctrine Migrations. The helper, after
// the PHP previews' shared start, is piped to the local php in a release whose vendor/autoload.php stands in for the
// app: a kernel and the slice of Doctrine Migrations' API the helper calls, which records what it was asked. Real
// Doctrine runs in the VM scenarios and the manual check.

const helper = previewHelper('doctrine').text;
const MARKER = '00112233445566778899aabbccddeeff';
const phpPresent = hasPhp();
if (!phpPresent)
  console.warn(`doctrine-preview.test.ts: ${NO_PHP_NOTICE}: the Doctrine preview tests are skipped`);

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** The stand-in app: its table exists unless `tableMissing`, and `pending` versions wait, each with one statement. */
const AUTOLOAD = `<?php
namespace App { class Kernel {
  public function __construct(public string $env, public bool $debug) { file_put_contents('calls.log', "kernel $env\\n", FILE_APPEND); }
  public function boot(): void {}
} }
namespace Symfony\\Bundle\\FrameworkBundle\\Console { class Application {
  public function __construct(object $kernel) {}
  public function find(string $name): object { file_put_contents('calls.log', "find $name\\n", FILE_APPEND); return new \\Doctrine\\Migrations\\Tools\\Console\\Command\\MigrateCommand(); }
} }
namespace Doctrine\\Migrations\\Tools\\Console\\Command {
  abstract class DoctrineCommand { protected function getDependencyFactory(): object { return new \\Stub\\Factory(); } }
  class MigrateCommand extends DoctrineCommand {}
}
namespace Doctrine\\Migrations { class MigratorConfiguration {
  public bool $dryRun = false;
  public function setDryRun(bool $dryRun): self { $this->dryRun = $dryRun; return $this; }
  public function setNoMigrationException(bool $no): self { return $this; }
} }
namespace Doctrine\\DBAL\\Platforms { class PostgreSQLPlatform {} }
namespace Stub {
  $GLOBALS['pending'] = array_filter(explode(',', (string) getenv('STUB_PENDING')));
  class Factory {
    public function getConnection(): object { return new Connection(); }
    public function getConfiguration(): object { return new class { public function getMetadataStorageConfiguration(): object { return new class { public function getTableName(): string { return 'doctrine_migration_versions'; } }; } }; }
    public function getMigrationRepository(): object { return new class { public function getMigrations(): array { return ['DoctrineMigrations\\\\Version1', 'DoctrineMigrations\\\\Version2']; } }; }
    public function getVersionAliasResolver(): object { return new class { public function resolveVersionAlias(string $alias): string { return 'DoctrineMigrations\\\\Version2'; } }; }
    public function getMigrationPlanCalculator(): object { return new class { public function getPlanUntilVersion(string $version): object { return new Plan($GLOBALS['pending']); } }; }
    public function getMigrator(): object { return new class {
      public function migrate(object $plan, \\Doctrine\\Migrations\\MigratorConfiguration $configuration): array {
        file_put_contents('calls.log', 'migrate dryRun=' . var_export($configuration->dryRun, true) . "\\n", FILE_APPEND);
        $queries = [];
        foreach ($plan->getItems() as $item) $queries[(string) $item->getVersion()] = [new Query('ALTER TABLE posts DROP title', []), new Query('INSERT INTO coupons (code, at) VALUES (?, ?)', ['WELCOME10', new \\DateTimeImmutable('2026-11-14 10:00:00')])];
        return $queries;
      }
    }; }
  }
  class Connection {
    private bool $active = false;
    public function executeStatement(string $sql): int { file_put_contents('calls.log', "session $sql\\n", FILE_APPEND); return 0; }
    public function beginTransaction(): void { $this->active = true; file_put_contents('calls.log', "begin\\n", FILE_APPEND); }
    public function isTransactionActive(): bool { return $this->active; }
    public function rollBack(): void { $this->active = false; file_put_contents('calls.log', "rollback\\n", FILE_APPEND); }
    public function getDatabasePlatform(): object { return new \\Doctrine\\DBAL\\Platforms\\PostgreSQLPlatform(); }
    public function createSchemaManager(): object { return new class { public function tablesExist(array $tables): bool { return getenv('STUB_TABLE') !== 'missing'; } }; }
  }
  class Plan implements \\Countable {
    public function __construct(private array $versions) {}
    public function count(): int { return count($this->versions); }
    public function getItems(): array { return array_map(fn ($v) => new class ($v) { public function __construct(private string $v) {} public function getVersion(): string { return $this->v; } }, $this->versions); }
  }
  class Query {
    public function __construct(private string $sql, private array $parameters) {}
    public function getStatement(): string { return $this->sql; }
    public function getParameters(): array { return $this->parameters; }
  }
}
`;

function app(files = true): string {
  const root = mkdtempSync(join(tmpdir(), 'suite-doctrine-preview-'));
  roots.push(root);
  if (files) {
    mkdirSync(join(root, 'vendor'));
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'vendor', 'autoload.php'), AUTOLOAD);
    writeFileSync(join(root, 'src', 'Kernel.php'), '<?php\n');
  }
  return root;
}

function preview(root: string, env: Record<string, string> = {}): StageMigrations {
  const run = spawnSync('php', ['-d', 'display_errors=stderr', '--', MARKER], {
    cwd: root,
    input: helper,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, ...env },
  });
  expect(run.status, run.stderr).toBe(0);
  const parser = new StageStreamParser(MARKER);
  const events: StageEvent[] = [...parser.push(Buffer.from(run.stdout)), ...parser.end()];
  const found = events.filter((event) => event.type === 'migrations');
  expect(found, run.stdout + run.stderr).toHaveLength(1);
  const { driver, pending, tableMissing, error } = found[0] as Extract<StageEvent, { type: 'migrations' }>;
  return { driver, pending, tableMissing, error };
}

describe.skipIf(!phpPresent)('the Doctrine migration preview', () => {
  it('collects each pending migration’s SQL in Doctrine’s dry run, in production, and names the engine', () => {
    const root = app();
    expect(preview(root, { STUB_PENDING: 'DoctrineMigrations\\Version2' })).toEqual({
      driver: 'pgsql',
      pending: [
        {
          name: 'DoctrineMigrations\\Version2',
          statements: [
            { sql: 'ALTER TABLE posts DROP title', bindings: [] },
            {
              sql: 'INSERT INTO coupons (code, at) VALUES (?, ?)',
              bindings: ['WELCOME10', '2026-11-14 10:00:00'],
            },
          ],
        },
      ],
      tableMissing: false,
      error: null,
    });
    // In a read-only session, in a transaction rolled back: a migration's own writes fail the preview.
    expect(readFileSync(join(root, 'calls.log'), 'utf8')).toBe(
      [
        'kernel prod',
        'find doctrine:migrations:migrate',
        'session SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY',
        'begin',
        'migrate dryRun=true',
        'rollback',
        '',
      ].join('\n'),
    );
  });

  it('runs nothing when nothing is pending, and says when Doctrine’s table is missing', () => {
    const root = app();
    expect(preview(root, { STUB_TABLE: 'missing' })).toEqual({
      driver: 'pgsql',
      pending: [],
      tableMissing: true,
      error: null,
    });
    expect(readFileSync(join(root, 'calls.log'), 'utf8')).not.toContain('migrate');
  });

  it('fails as a preview, never the deploy, without the app to boot', () => {
    expect(preview(app(false))).toMatchObject({
      pending: [],
      error: 'The release has no vendor/autoload.php or src/Kernel.php to boot.',
    });
  });
});
