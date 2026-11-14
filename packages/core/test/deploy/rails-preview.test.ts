import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { previewScript } from '#core/applets/deploy/runner/script';
import { StageStreamParser } from '#core/applets/deploy/runner/stream';
import type { StageEvent, StageMigrations } from '#core/applets/deploy/runner/types';

// Rails' migration preview (2.81.0; deploy spec §3.5). The helper is piped to the local ruby in a release whose
// config/environment.rb stands in for the app: the slice of Active Record the helper calls, from Rails 6.1 to 7.1+,
// whose "database" is calls.log, a line for each statement that was actually sent. Writes must never reach it. Real
// Rails runs in the VM scenarios.

const MARKER = '00112233445566778899aabbccddeeff';
const rubyPresent = spawnSync('ruby', ['-e', 'exit 0'], { timeout: 10_000 }).status === 0;
if (!rubyPresent)
  console.warn('rails-preview.test.ts: no ruby on this machine: the Rails preview tests are skipped');

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/**
 * The stand-in app. STUB_AR is Active Record's version; STUB_ADAPTER postgresql, sqlite, mysql or mariadb;
 * STUB_APPLIED the versions schema_migrations holds (STUB_TABLE=missing: no table); STUB_READ_ONLY what the session's
 * check answers; STUB_DBS how many databases the environment migrates; STUB_FAIL and STUB_BIG change the second
 * migration. Each migration's body runs against the connection the pool gives it, as Migration#migrate does.
 */
const ENVIRONMENT = `
LOG = File.join(__dir__, '..', 'calls.log')
def stub_log(line) File.open(LOG, 'a') { |file| file.puts(line) } end
AR = Gem::Version.new(ENV.fetch('STUB_AR', '7.1.3'))
V71 = Gem::Version.new('7.1')
V72 = Gem::Version.new('7.2')

module Rails
  def self.env; ENV['RAILS_ENV'] || ENV['RACK_ENV'] || 'development'; end
end
stub_log("boot #{Rails.env}")
puts 'booted'

module ActiveRecord
  def self.version; AR; end
  class Rollback < StandardError; end
  class Result
    attr_reader :columns, :rows
    def initialize(columns, rows, types = {}) @columns = columns; @rows = rows end
  end
  class Migration
    class << self; attr_accessor :verbose; end
    self.verbose = true
  end
  Bind = Struct.new(:value) do
    def value_for_database; value; end
  end
  class Proxy
    attr_reader :version, :filename
    def initialize(version, filename, &body) @version = version; @filename = filename; @body = body end
    def migrate(direction)
      raise ArgumentError, direction.to_s unless direction == :up
      puts "== #{filename}: migrating" if Migration.verbose
      Base.connection_pool.with_connection { |connection| @body.call(connection) }
    end
  end
  class Context
    attr_reader :migrations
    def initialize(migrations) @migrations = migrations end
    def get_all_versions; ENV.fetch('STUB_APPLIED', '20260101000000').split(',').map(&:to_i); end
  end

  module ConnectionAdapters
    class Adapter
      def adapter_name; 'PostgreSQL'; end
      def write_query?(sql) sql !~ /\\A\\s*(SELECT|SHOW|SET|PRAGMA|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\\b/i end
      def execute(sql, name = nil) send_sql(sql) end
      def exec_query(sql, name = 'SQL', binds = [], prepare: false) send_sql(sql, binds) end
      def exec_insert(sql, name = nil, binds = [], pk = nil, sequence_name = nil, returning: nil) send_sql(sql, binds) end
      def exec_update(sql, name = nil, binds = []) send_sql(sql, binds); 1 end
      def exec_delete(sql, name = nil, binds = []) send_sql(sql, binds); 1 end
      def select_value(sql) exec_query(sql, 'SQL').rows.first.first end
      def table_exists?(name) name == 'schema_migrations' && ENV['STUB_TABLE'] != 'missing' end
      def migration_context; Context.new(MIGRATIONS); end
      def transaction
        send_sql('BEGIN')
        yield
        send_sql('COMMIT')
      rescue Rollback
        send_sql('ROLLBACK')
      rescue StandardError
        send_sql('ROLLBACK')
        raise
      end

      private

      def send_sql(sql, binds = [])
        stub_log("sent #{sql}")
        answers = { 'SHOW transaction_read_only' => ENV.fetch('STUB_READ_ONLY', 'on'),
                    'PRAGMA query_only' => ENV.fetch('STUB_READ_ONLY', '1'), 'SELECT COUNT(*) FROM posts' => 3 }
        Result.new(['value'], [[answers[sql]]])
      end
    end

    # Rails 7.1+: the public methods go through internal_exec_query and the private raw_execute.
    if AR >= V71
      class Adapter
        def execute(sql, name = nil, allow_retry: false) raw_execute(sql, name, allow_retry: allow_retry) end
        def exec_query(sql, name = 'SQL', binds = [], prepare: false) internal_exec_query(sql, name, binds, prepare: prepare) end
        def internal_exec_query(sql, name = 'SQL', binds = [], prepare: false, async: false) raw_execute(sql, name, binds, prepare: prepare) end

        private

        def raw_execute(sql, name = nil, binds = [], prepare: false, allow_retry: false) send_sql(sql, binds) end
      end
    end

    class PostgreSQLAdapter < Adapter; end
    class SQLite3Adapter < Adapter
      def adapter_name; 'SQLite'; end

      private

      def alter_table(table_name, foreign_keys = [], **options) send_sql("-- copy #{table_name}") end
    end
    class Mysql2Adapter < Adapter
      def adapter_name; 'Mysql2'; end
      def mariadb?; ENV['STUB_ADAPTER'] == 'mariadb'; end
    end
  end

  class Pool
    def initialize(connection) @connection = connection end
    def with_connection; yield @connection; end
    define_method(:migration_context) { Context.new(MIGRATIONS) } if AR >= V72
  end

  ADAPTERS = { 'postgresql' => ConnectionAdapters::PostgreSQLAdapter, 'sqlite' => ConnectionAdapters::SQLite3Adapter,
               'mysql' => ConnectionAdapters::Mysql2Adapter, 'mariadb' => ConnectionAdapters::Mysql2Adapter }.freeze

  class Base
    @connection = ADAPTERS.fetch(ENV.fetch('STUB_ADAPTER', 'postgresql')).new
    class << self
      def connection; @connection; end
      def connection_pool; @pool ||= Pool.new(@connection); end
      def schema_migrations_table_name; 'schema_migrations'; end
      def configurations
        Struct.new(:count) { def configs_for(env_name:) Array.new(count) { env_name } end }.new(Integer(ENV.fetch('STUB_DBS', '1')))
      end
    end
    define_singleton_method(:lease_connection) { @connection } if AR >= V72
  end

  MIGRATIONS = [
    Proxy.new(20260101000000, '/app/db/migrate/20260101000000_create_posts.rb') { |c| c.execute('CREATE TABLE posts (id integer)') },
    Proxy.new(20260102000000, '/app/db/migrate/20260102000000_add_slug_to_posts.rb') do |c|
      c.execute('ALTER TABLE posts ADD COLUMN slug varchar')
      stub_log("count #{c.select_value('SELECT COUNT(*) FROM posts')}")
      c.exec_update('UPDATE posts SET slug = $1, published_at = $2 WHERE id = $3', 'Post Update',
                    [Bind.new('hello'), Bind.new(Time.utc(2026, 11, 14, 10, 0, 0)), 7])
      puts 'backfilled'
      raise 'the slug is taken' if ENV['STUB_FAIL']
      (ENV['STUB_BIG'] ? 2000 : 0).times { |i| c.execute("INSERT INTO big VALUES (#{i}, '#{'x' * 100}')") }
    end,
    Proxy.new(20260103000000, '/app/db/migrate/20260103000000_index_posts_slug.rb') do |c|
      if c.respond_to?(:alter_table, true)
        c.send(:alter_table, 'posts')
      elsif AR >= V71
        c.internal_exec_query('INSERT INTO tags (name) VALUES ($1)', 'Tag Create', [Bind.new('rails')])
        c.send(:raw_execute, 'CREATE INDEX index_posts_on_slug ON posts (slug)', 'SQL')
        stub_log("raw_execute private: #{c.class.private_method_defined?(:raw_execute)}")
      else
        c.exec_insert('INSERT INTO tags (name) VALUES ($1)', 'Tag Create', [Bind.new('rails')])
        c.execute('CREATE INDEX index_posts_on_slug ON posts (slug)')
      end
    end,
  ].freeze
end
`;

const ALL_APPLIED = '20260101000000,20260102000000,20260103000000';

function app(files = true): string {
  const root = mkdtempSync(join(tmpdir(), 'suite-rails-preview-'));
  roots.push(root);
  if (files) {
    mkdirSync(join(root, 'config'));
    writeFileSync(join(root, 'config', 'environment.rb'), ENVIRONMENT);
  }
  return root;
}

const calls = (root: string): string[] =>
  readFileSync(join(root, 'calls.log'), 'utf8')
    .split('\n')
    .filter((line) => line !== '');

interface Run {
  event: StageMigrations;
  stdout: string;
}

function preview(
  root: string,
  env: Record<string, string> = {},
  { run = 'bin/rails db:migrate', maxBytes = 4 * 1024 * 1024 } = {},
): Run {
  // The server's own environment is what the test gives it, never this machine's.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => name !== 'RAILS_ENV' && name !== 'RACK_ENV'),
  );
  const result = spawnSync('ruby', ['-', MARKER, String(maxBytes)], {
    cwd: root,
    input: previewScript('rails', run),
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...inherited, ...env },
  });
  expect(result.status, result.stderr).toBe(0);
  const parser = new StageStreamParser(MARKER);
  const events: StageEvent[] = [...parser.push(Buffer.from(result.stdout)), ...parser.end()];
  const found = events.filter((event) => event.type === 'migrations');
  expect(found, result.stdout + result.stderr).toHaveLength(1);
  const { driver, pending, tableMissing, error } = found[0] as Extract<StageEvent, { type: 'migrations' }>;
  return { event: { driver, pending, tableMissing, error }, stdout: result.stdout };
}

const RECORDED = [
  {
    name: '20260102000000_add_slug_to_posts',
    statements: [
      { sql: 'ALTER TABLE posts ADD COLUMN slug varchar', bindings: [] },
      {
        sql: 'UPDATE posts SET slug = $1, published_at = $2 WHERE id = $3',
        bindings: ['hello', '2026-11-14 10:00:00', 7],
      },
    ],
  },
  {
    name: '20260103000000_index_posts_slug',
    statements: [
      { sql: 'INSERT INTO tags (name) VALUES ($1)', bindings: ['rails'] },
      { sql: 'CREATE INDEX index_posts_on_slug ON posts (slug)', bindings: [] },
    ],
  },
];

describe.skipIf(!rubyPresent)('the Rails migration preview', () => {
  it.each(['6.1.7', '7.1.3', '7.2.1', '8.0.0'])(
    'records each pending migration’s writes without sending them, and sends its reads (Active Record %s)',
    (version) => {
      const root = app();
      const { event, stdout } = preview(root, { STUB_AR: version });
      expect(event).toEqual({ driver: 'pgsql', pending: RECORDED, tableMissing: false, error: null });
      // In a read-only session, in a transaction rolled back; only the reads reached the database.
      expect(calls(root)).toEqual([
        'boot development',
        'sent SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY',
        'sent BEGIN',
        'sent SHOW transaction_read_only',
        'sent SELECT COUNT(*) FROM posts',
        'count 3',
        ...(version === '6.1.7' ? [] : ['raw_execute private: true']),
        'sent ROLLBACK',
      ]);
      // What the app and its migrations print stays out of the event's stream; push-to-deploy counts its names.
      expect(stdout.split('\n').filter((line) => line !== '')).toHaveLength(1);
      expect(stdout).toContain('{"name":"20260102000000_add_slug_to_posts"');
    },
  );

  it('boots the app in the environment the migrate command names, else the server’s', () => {
    const named = app();
    preview(named, { RAILS_ENV: 'production' }, { run: 'RAILS_ENV=staging bin/rails db:migrate' });
    expect(calls(named)[0]).toBe('boot staging');
    const own = app();
    preview(own, { RAILS_ENV: 'production' });
    expect(calls(own)[0]).toBe('boot production');
  });

  it('runs nothing when nothing is pending, and counts every migration pending without schema_migrations', () => {
    const none = app();
    expect(preview(none, { STUB_APPLIED: ALL_APPLIED }).event).toEqual({
      driver: 'pgsql',
      pending: [],
      tableMissing: false,
      error: null,
    });
    expect(calls(none)).toEqual(['boot development']);
    const fresh = app();
    const { event } = preview(fresh, { STUB_TABLE: 'missing' });
    expect(event.tableMissing).toBe(true);
    expect(event.pending.map((migration) => migration.name)).toEqual([
      '20260101000000_create_posts',
      ...RECORDED.map((migration) => migration.name),
    ]);
  });

  it('makes SQLite’s session read-only, and fails rather than show a table Rails changes by copying it', () => {
    const root = app();
    expect(preview(root, { STUB_ADAPTER: 'sqlite' }).event).toEqual({
      driver: 'sqlite',
      pending: [],
      tableMissing: false,
      error:
        '20260103000000_index_posts_slug: On SQLite, Rails changes the table posts by copying it, which the preview can’t show.',
    });
    const log = calls(root);
    expect(log.slice(0, 3)).toEqual(['boot development', 'sent PRAGMA query_only = ON', 'sent BEGIN']);
    expect(log.at(-1)).toBe('sent ROLLBACK');
    expect(log.join('\n')).not.toContain('copy');
  });

  it.each([
    ['mysql', 'MySQL'],
    ['mariadb', 'MariaDB'],
  ])('refuses %s with migrations pending, before it sends anything', (adapter, name) => {
    const root = app();
    expect(preview(root, { STUB_ADAPTER: adapter }).event).toEqual({
      driver: adapter,
      pending: [],
      tableMissing: false,
      error: `On ${name}, a schema change commits on its own, which no rollback undoes: the Rails preview runs only on PostgreSQL and SQLite.`,
    });
    expect(calls(root)).toEqual(['boot development']);
    // With nothing pending there is nothing to refuse.
    expect(preview(app(), { STUB_ADAPTER: adapter, STUB_APPLIED: ALL_APPLIED }).event.error).toBeNull();
  });

  it('runs no migration when the database doesn’t make the session read-only', () => {
    const root = app();
    expect(preview(root, { STUB_READ_ONLY: 'off' }).event).toMatchObject({
      driver: 'pgsql',
      pending: [],
      error: 'The database didn’t make the session read-only, so nothing was previewed.',
    });
    expect(calls(root)).not.toContain('count 3');
    expect(calls(root).at(-1)).toBe('sent ROLLBACK');
  });

  it('fails as a preview, rolled back, naming the migration that failed', () => {
    const root = app();
    expect(preview(root, { STUB_FAIL: '1' }).event).toMatchObject({
      driver: 'pgsql',
      pending: [],
      error: '20260102000000_add_slug_to_posts: RuntimeError: the slug is taken',
    });
    expect(calls(root).at(-1)).toBe('sent ROLLBACK');
  });

  it('stops recording once the preview outgrows the event', () => {
    const { event } = preview(app(), { STUB_BIG: '1' }, { maxBytes: 64 * 1024 });
    expect(event).toMatchObject({
      pending: [],
      error: 'The migration preview is larger than 64 KiB, so it is not shown.',
    });
  });

  it('refuses an app with several databases, and Rails before 6.1', () => {
    expect(preview(app(), { STUB_DBS: '2' }).event.error).toBe(
      'The Rails preview covers one database, and this app migrates 2.',
    );
    expect(preview(app(), { STUB_AR: '6.0.6' }).event.error).toBe(
      'The Rails preview needs Rails 6.1 or newer; this app has 6.0.6.',
    );
  });

  it('fails as a preview, never the deploy, without the app to boot', () => {
    expect(preview(app(false)).event).toMatchObject({
      pending: [],
      error: 'The release has no config/environment.rb to boot.',
    });
  });
});
