import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { CAPTURED_REQUEST_ID_PATTERN } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { capturePhpDir, installCapturePhp } from '#core/capture/php/install';
import { readSpool, SPOOL_LINE_MAX_BYTES, type SpoolLine } from '#core/capture/php/line';
import { NO_PHP_NOTICE, usablePhp } from '../code/php';

// Capture and snapshot design §3.2, §4.3 and §5.4 (WP 13.20c), against the local php: the recorder's line matches the
// schema the core reads it with, under its caps, written only once Laravel booted it; and the prepend, under PHP's own
// server and a stand-in Laravel, hooks nothing without SUITE_CAPTURE_DIR, for a share's unrecorded visitor, or for
// Laravel 9, and otherwise moves both of Laravel's manifests into the site's capture folder, with {brand}'s provider
// added, writing nothing in the project.

const php = usablePhp();
if (php === null) console.warn(`php-hook.test.ts: ${NO_PHP_NOTICE}, so these tests are skipped`);

const roots: string[] = [];
const servers: ChildProcess[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.kill('SIGKILL');
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-capture-hook-')));
  roots.push(root);
  return root;
};

const ROUTER_ID = 'r_0191f0a0b1c27abc8def0123456789ab';

/** The records in a spool folder, and how many lines were dropped. */
function spooled(spool: string): { records: SpoolLine[]; dropped: number } {
  if (!existsSync(spool)) return { records: [], dropped: 0 };
  const records: SpoolLine[] = [];
  let dropped = 0;
  for (const name of readdirSync(spool)) {
    const read = readSpool(readFileSync(path.join(spool, name), 'utf8'));
    records.push(...read.records);
    dropped += read.dropped;
  }
  return { records, dropped };
}

/**
 * Runs `body` as an app file (`<base>/app/Scenario.php`) between the recorder's start and its finish, with `booted` as
 * Laravel's provider would set it.
 */
async function record(
  body: string,
  options: { booted?: boolean; requestId?: string; memoryLimit?: string } = {},
) {
  const dataDir = temp();
  await installCapturePhp(dataDir);
  const base = path.join(dataDir, 'shop');
  const spool = path.join(dataDir, 'capture', 'sites', 'site-1', 'spool');
  mkdirSync(path.join(base, 'app'), { recursive: true });
  const dir = capturePhpDir(dataDir);
  writeFileSync(
    path.join(base, 'app', 'Scenario.php'),
    [
      '<?php',
      `require ${JSON.stringify(path.join(dir, 'query-facts.php'))};`,
      `require ${JSON.stringify(path.join(dir, 'Spool.php'))};`,
      `require ${JSON.stringify(path.join(dir, 'Recorder.php'))};`,
      'use SuiteCapture\\Recorder;',
      "$_SERVER['REQUEST_METHOD'] = 'POST';",
      "$_SERVER['REQUEST_URI'] = '/orders?page=2';",
      `$_SERVER['HTTP_X_REQUEST_ID'] = ${JSON.stringify(options.requestId ?? ROUTER_ID)};`,
      `Recorder::start(${JSON.stringify(base)}, ${JSON.stringify(spool)}, false);`,
      options.booted === false ? '' : 'Recorder::booted();',
      body,
      'Recorder::finish();',
      'Recorder::finish();',
    ].join('\n'),
  );
  const run = spawnSync(
    php!,
    ['-d', `memory_limit=${options.memoryLimit ?? '512M'}`, path.join(base, 'app', 'Scenario.php')],
    { encoding: 'utf8', timeout: 60_000 },
  );
  expect(run.status, run.stderr + run.stdout).toBe(0);
  return spooled(spool);
}

const FAKES = `
final class FakeConnection {
  public function prepareBindings(array $b): array { return array_map(fn ($v) => is_bool($v) ? (int) $v : $v, $b); }
  public function getDriverName(): string { return 'mysql'; }
  public function getDatabaseName(): string { return 'shop'; }
}
final class FakeAddress { public function __construct(private string $a) {} public function toString(): string { return $this->a; } }
final class FakePart {
  public function getFilename(): string { return 'invoice.pdf'; }
  public function getMediaType(): string { return 'application'; }
  public function getMediaSubtype(): string { return 'pdf'; }
  public function getBody(): string { return str_repeat('x', 1234); }
}
final class FakeEmail {
  public function getSubject(): string { return 'Your order'; }
  public function getFrom(): array { return [new FakeAddress('shop@example.test')]; }
  public function getTo(): array { return [new FakeAddress('Ana <ana@example.test>')]; }
  public function getCc(): array { return []; }
  public function getBcc(): array { return []; }
  public function getTextBody(): string { return 'Thanks'; }
  public function getHtmlBody(): string { return '<p>Thanks</p>'; }
  public function getAttachments(): array { return [new FakePart()]; }
}
final class FakeRoute { public function uri(): string { return 'orders/{order}'; } public function getName(): string { return 'orders.update'; } }
final class FakeRequest { public function route(): FakeRoute { return new FakeRoute(); } }
final class FakeResponse { public function getStatusCode(): int { return 201; } }
final class ShipOrder {}
function deep(): never { throw new RuntimeException('Out of stock'); }
`;

describe.skipIf(php === null)('the recorder', () => {
  it('writes one line the core’s schema reads: queries, logs, mail, jobs, the exception, route and status', async () => {
    const { records, dropped } = await record(
      [
        FAKES,
        "Recorder::query((object) ['sql' => 'update orders set paid = ? where id = ?', 'bindings' => [true, 7], 'time' => 1.5, 'connectionName' => 'mysql', 'connection' => new FakeConnection()]);",
        "Recorder::log((object) ['level' => 'WARNING', 'message' => 'Low stock', 'context' => ['sku' => 'A1', 'e' => new LogicException('why')]]);",
        "Recorder::log((object) ['level' => 'shout', 'message' => 'odd', 'context' => []]);",
        "Recorder::mail((object) ['message' => new FakeEmail(), 'data' => ['mailer' => 'smtp']]);",
        "Recorder::job((object) ['job' => new ShipOrder(), 'queue' => 'emails', 'connectionName' => 'redis', 'delay' => 30, 'payload' => '{\"a\":1}']);",
        "Recorder::job((object) ['job' => 'App\\\\Jobs\\\\Legacy', 'connectionName' => 'sync', 'id' => '1', 'payload' => null]);",
        'try { deep(); } catch (Throwable $e) { Recorder::exception($e); }',
        "Recorder::handled((object) ['request' => new FakeRequest(), 'response' => new FakeResponse()]);",
      ].join('\n'),
    );
    expect(dropped).toBe(0);
    expect(records).toHaveLength(1);
    const line = records[0]!;
    expect(line).toMatchObject({ requestId: ROUTER_ID, method: 'POST', path: '/orders', status: 201 });
    expect(line.route).toEqual({ name: 'orders.update', uri: '/orders/{order}' });
    expect(line.queries).toEqual([
      {
        sql: 'update orders set paid = ? where id = ?',
        bindings: [1, 7],
        timeMs: 1.5,
        connection: 'mysql',
        origin: { file: 'app/Scenario.php', line: expect.any(Number) as number },
        driver: 'mysql',
        database: 'shop',
        rows: null,
        altered: false,
      },
    ]);
    expect(line.logs.map((log) => [log.level, log.message])).toEqual([
      ['warning', 'Low stock'],
      ['debug', 'odd'],
    ]);
    expect(JSON.parse(line.logs[0]!.context!)).toEqual({
      sku: 'A1',
      e: { exception: 'LogicException', message: 'why' },
    });
    expect(line.mail).toEqual([
      {
        mailer: 'smtp',
        subject: 'Your order',
        from: ['shop@example.test'],
        to: ['Ana <ana@example.test>'],
        cc: [],
        bcc: [],
        text: 'Thanks',
        html: '<p>Thanks</p>',
        attachments: [{ name: 'invoice.pdf', type: 'application/pdf', size: 1234 }],
      },
    ]);
    expect(line.jobs.map((job) => ({ ...job, at: 'at' }))).toEqual([
      { job: 'ShipOrder', queue: 'emails', connection: 'redis', delay: 30, payloadBytes: 7, at: 'at' },
      // Laravel 10's JobQueued has no queue or delay.
      {
        job: 'App\\Jobs\\Legacy',
        queue: null,
        connection: 'sync',
        delay: null,
        payloadBytes: null,
        at: 'at',
      },
    ]);
    expect(line.exceptions[0]).toMatchObject({
      class: 'RuntimeException',
      message: 'Out of stock',
      file: 'app/Scenario.php',
    });
    expect(line.exceptions[0]!.trace[0]).toMatchObject({
      file: 'app/Scenario.php',
      call: 'deep',
      vendor: false,
    });
    // The recorder's own files are never an origin or in a trace.
    expect(JSON.stringify(line)).not.toContain('Recorder.php');
  });

  it('caps the queries and marks them truncated, and cuts a long statement and its bindings', async () => {
    const { records } = await record(
      [
        FAKES,
        "for ($i = 0; $i < 1001; $i++) Recorder::query((object) ['sql' => 'select 1', 'bindings' => [], 'time' => 0, 'connectionName' => 'mysql']);",
      ].join('\n'),
    );
    expect(records[0]!.queries).toHaveLength(1000);
    expect(records[0]!.truncated.queries).toBe(true);

    const long = await record(
      "Recorder::query((object) ['sql' => str_repeat('x', 70000), 'bindings' => array_merge([str_repeat('b', 20000)], array_fill(0, 1000, 'b')), 'time' => 0, 'connectionName' => 'mysql']);",
    );
    const query = long.records[0]!.queries[0]!;
    expect(query.sql).toHaveLength(65_536);
    expect(query.bindings).toHaveLength(1000);
    expect((query.bindings[0] as string).length).toBe(10_240);
    expect(query.altered).toBe(true);
  });

  it('stops keeping queries at the line cap, and marks them truncated', async () => {
    const { records, dropped } = await record(
      "for ($i = 0; $i < 300; $i++) Recorder::query((object) ['sql' => str_repeat('s', 20000), 'bindings' => [], 'time' => 0, 'connectionName' => 'mysql']);",
    );
    expect(dropped).toBe(0);
    // The record stops keeping queries once it would pass the line cap (review of #359), so it never sheds.
    expect(records[0]!.queries.length).toBeGreaterThan(150);
    expect(records[0]!.queries.length).toBeLessThan(300);
    expect(records[0]!.truncated.queries).toBe(true);
    expect(JSON.stringify(records[0]).length).toBeLessThan(SPOOL_LINE_MAX_BYTES);
  });

  it('stays within memory_limit on a request too big for one line: it stops keeping queries past the line cap', async () => {
    // Review of #359, blocker 1: 1,000 inserts of 1,000 bindings each, at a 128M limit.
    const { records, dropped } = await record(
      "$row = array_fill(0, 1000, str_repeat('v', 100)); for ($i = 0; $i < 1000; $i++) Recorder::query((object) ['sql' => 'insert into t values (?)', 'bindings' => $row, 'time' => 0, 'connectionName' => 'mysql']);",
      { memoryLimit: '128M' },
    );
    expect(dropped).toBe(0);
    expect(records[0]!.truncated.queries).toBe(true);
    expect(records[0]!.queries.length).toBeGreaterThan(0);
    expect(records[0]!.queries.length).toBeLessThan(1000);
  });

  it('keeps a record whose SQL, log, exception or mail holds invalid UTF-8, under its caps', async () => {
    // Review of #359, blocker 2: each invalid byte would grow to U+FFFD past the cap.
    const { records, dropped } = await record(
      [
        FAKES,
        '$bad = str_repeat("\\xff", 70000);',
        "Recorder::query((object) ['sql' => $bad, 'bindings' => [], 'time' => 0, 'connectionName' => 'mysql']);",
        "Recorder::log((object) ['level' => 'info', 'message' => $bad, 'context' => ['x' => $bad]]);",
        'Recorder::exception(new RuntimeException($bad));',
        'final class BadEmail { public function getSubject(): string { return str_repeat("\\xff", 2000); } public function getTextBody(): string { return str_repeat("\\xff", 70000); } }',
        "Recorder::mail((object) ['message' => new BadEmail(), 'data' => []]);",
      ].join('\n'),
    );
    expect(dropped).toBe(0);
    const line = records[0]!;
    expect(line.queries[0]!.sql).toMatch(/^�+$/);
    expect(Buffer.byteLength(line.queries[0]!.sql)).toBeLessThanOrEqual(65_536);
    expect(Buffer.byteLength(line.logs[0]!.message)).toBeLessThanOrEqual(4096);
    expect(line.exceptions[0]!.message).toMatch(/^�+$/);
    expect(Buffer.byteLength(line.mail[0]!.text!)).toBeLessThanOrEqual(65_536);
  });

  it('cuts an exception’s class to its cap, and takes no request id with a trailing newline', async () => {
    const { records } = await record(
      "$c = str_repeat('E', 600); eval(\"class $c extends RuntimeException {}\"); Recorder::exception(new $c('x'));",
      { requestId: `${ROUTER_ID}\n` },
    );
    expect(records[0]!.exceptions[0]!.class).toHaveLength(512);
    expect(records[0]!.requestId).toMatch(/^a_/);
  });

  it('writes nothing when Laravel never booted it, and makes its own id when the router sent none', async () => {
    expect(
      (await record("Recorder::log((object) ['level' => 'info', 'message' => 'x']);", { booted: false }))
        .records,
    ).toEqual([]);
    const own = await record('', { requestId: 'r_forged' });
    expect(own.records[0]!.requestId).toMatch(/^a_/);
    expect(own.records[0]!.requestId).toMatch(CAPTURED_REQUEST_ID_PATTERN);
  });
});

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** A stand-in Laravel app: Composer's record of it, PackageManifest and Filesystem, and an index that reports. */
function fakeLaravel(root: string): string {
  const base = path.join(root, 'shop');
  for (const dir of ['public', 'vendor/composer', 'bootstrap/cache'])
    mkdirSync(path.join(base, dir), { recursive: true });
  writeFileSync(path.join(base, 'artisan'), '<?php');
  writeFileSync(path.join(base, 'composer.json'), '{}');
  writeFileSync(path.join(base, 'vendor', 'composer', 'installed.json'), '{"packages":[]}');
  writeFileSync(
    path.join(base, 'vendor', 'autoload.php'),
    `<?php
namespace Composer { if (!class_exists(InstalledVersions::class, false)) { final class InstalledVersions {
  public static function isInstalled(string $p): bool { return $p === 'laravel/framework'; }
  public static function getVersion(string $p): string { return getenv('FAKE_LARAVEL') ?: '12.69.0.0'; } } } }
namespace Illuminate\\Filesystem { if (!class_exists(Filesystem::class, false)) { final class Filesystem {} } }
namespace Illuminate\\Foundation { if (!class_exists(PackageManifest::class, false)) { final class PackageManifest {
  public function __construct(public $files, public $basePath, public $manifestPath) {}
  public function build(): void { file_put_contents($this->manifestPath, '<?php return ' . var_export(['laravel/tinker' => ['providers' => ['Laravel\\\\Tinker\\\\TinkerServiceProvider']]], true) . ';'); } } } }
`,
  );
  writeFileSync(
    path.join(base, 'public', 'index.php'),
    `<?php echo json_encode(['packages' => $_SERVER['APP_PACKAGES_CACHE'] ?? null, 'services' => $_SERVER['APP_SERVICES_CACHE'] ?? null, 'recording' => class_exists('SuiteCapture\\\\Recorder', false) && \\SuiteCapture\\Recorder::started()]);`,
  );
  // Laravel's own server.php: the public folder is the working folder.
  writeFileSync(path.join(base, 'server.php'), `<?php require_once getcwd() . '/index.php';`);
  return base;
}

/** PHP's server on the app as the hooked `web` process runs, answering `get`. */
async function serve(base: string, prepend: string, env: Record<string, string>) {
  const port = await freePort();
  const server = spawn(
    php!,
    ['-d', `auto_prepend_file=${prepend}`, '-S', `127.0.0.1:${port}`, path.join(base, 'server.php')],
    {
      cwd: path.join(base, 'public'),
      env: { PATH: process.env['PATH'] ?? '', ...env },
      stdio: 'ignore',
    },
  );
  servers.push(server);
  const get = async (headers: Record<string, string> = {}) =>
    (await (await fetch(`http://127.0.0.1:${port}/`, { headers })).json()) as {
      packages: string | null;
      services: string | null;
      recording: boolean;
    };
  for (let tries = 0; tries < 100; tries += 1) {
    try {
      await get();
      return get;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error('PHP’s server never answered');
}

const projectFiles = (base: string): string[] =>
  readdirSync(base, { recursive: true, encoding: 'utf8' }).sort();

describe.skipIf(php === null)('the prepend', () => {
  it('moves both manifests into the site’s capture folder, with the provider added, and writes nothing in the project', async () => {
    const dataDir = temp();
    await installCapturePhp(dataDir);
    const base = fakeLaravel(dataDir);
    const before = projectFiles(base);
    const state = path.join(dataDir, 'capture', 'sites', 'site-1');
    const get = await serve(base, path.join(capturePhpDir(dataDir), 'prepend.php'), {
      SUITE_CAPTURE_DIR: path.join(state, 'spool'),
    });
    expect(await get()).toEqual({
      packages: path.join(state, 'packages.php'),
      services: path.join(state, 'services.php'),
      recording: true,
    });
    const manifest = readFileSync(path.join(state, 'packages.php'), 'utf8');
    expect(manifest).toContain("'suite/capture'");
    expect(manifest).toContain('SuiteCapture\\\\CaptureServiceProvider');
    expect(manifest).toContain('Laravel\\\\Tinker\\\\TinkerServiceProvider');
    expect(projectFiles(base)).toEqual(before);
    // A share's visitor nobody chose to record isn't hooked; one the user chose is.
    expect(await get({ 'X-Suite-Via': 'share' })).toMatchObject({ packages: null, recording: false });
    expect(await get({ 'X-Suite-Via': 'share-recorded' })).toMatchObject({ recording: true });
    // Review of #359, item 8: any other value is skipped too.
    expect(await get({ 'X-Suite-Via': 'Share' })).toMatchObject({ packages: null, recording: false });
    // Laravel never booted the provider here, so no line was written.
    expect(spooled(path.join(state, 'spool')).records).toEqual([]);
  });

  it('hooks nothing without SUITE_CAPTURE_DIR, or for Laravel 9', async () => {
    const dataDir = temp();
    await installCapturePhp(dataDir);
    const base = fakeLaravel(dataDir);
    const prepend = path.join(capturePhpDir(dataDir), 'prepend.php');
    expect(await (await serve(base, prepend, {}))()).toEqual({
      packages: null,
      services: null,
      recording: false,
    });
    const old = await serve(base, prepend, {
      SUITE_CAPTURE_DIR: path.join(dataDir, 'capture', 'sites', 'site-1', 'spool'),
      FAKE_LARAVEL: '9.52.16.0',
    });
    expect(await old()).toMatchObject({ packages: null, recording: false });
  });

  it('returns at once outside a web request', async () => {
    const dataDir = temp();
    await installCapturePhp(dataDir);
    const base = fakeLaravel(dataDir);
    const run = spawnSync(
      php!,
      [
        '-d',
        `auto_prepend_file=${path.join(capturePhpDir(dataDir), 'prepend.php')}`,
        path.join(base, 'public', 'index.php'),
      ],
      {
        encoding: 'utf8',
        cwd: path.join(base, 'public'),
        env: { SUITE_CAPTURE_DIR: path.join(dataDir, 'spool') },
      },
    );
    expect(JSON.parse(run.stdout)).toEqual({ packages: null, services: null, recording: false });
  });
});
