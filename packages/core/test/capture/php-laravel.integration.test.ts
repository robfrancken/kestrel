import { spawn, type ChildProcess } from 'node:child_process';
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

import { afterEach, describe, expect, it } from 'vitest';

import { withCaptureHook } from '#core/applets/sites/detect';
import type { CaptureHook } from '#core/capture/php/hook';
import { installCapturePhp, verifiedCapturePhp } from '#core/capture/php/install';
import { readSpool, type SpoolLine } from '#core/capture/php/line';
import { fixtureCopy, LARAVEL_FIXTURE, removeFixtureCopies, usablePhp } from '../code/php';

// Capture and snapshot design §4.3 (WP 13.20c) on a real Laravel: the code runner's Laravel 12 fixture, with a web
// route added to its copy, run as `sites` runs a hooked `web` process. A request's line names the router's id, the
// route, the status, its query with its origin in routes/web.php, and its log; an exception the handler reports is
// recorded and still reported; and nothing is written in the project's bootstrap/cache. Needs a usable php and the
// fixture's vendor/ (composer install in packages/core/test/code/fixtures/laravel); skipped without them.

const php = usablePhp();
const ready = php !== null && existsSync(path.join(LARAVEL_FIXTURE, 'vendor', 'autoload.php'));
const ROUTER_ID = 'r_0191f0a0b1c27abc8def0123456789ab';

const servers: ChildProcess[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) server.kill('SIGKILL');
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  await removeFixtureCopies();
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** The fixture's copy with a public folder and two routes: one that queries and logs, one that throws. */
async function app(): Promise<string> {
  const root = await fixtureCopy();
  mkdirSync(path.join(root, 'public'), { recursive: true });
  mkdirSync(path.join(root, 'routes'), { recursive: true });
  writeFileSync(
    path.join(root, 'public', 'index.php'),
    "<?php\nrequire __DIR__.'/../vendor/autoload.php';\n(require_once __DIR__.'/../bootstrap/app.php')->handleRequest(Illuminate\\Http\\Request::capture());\n",
  );
  writeFileSync(
    path.join(root, 'routes', 'web.php'),
    [
      '<?php',
      'use Illuminate\\Support\\Facades\\DB;',
      'use Illuminate\\Support\\Facades\\Log;',
      'use Illuminate\\Support\\Facades\\Route;',
      "Route::get('/orders', function () { DB::select('select ? as one', [1]); Log::warning('Listed orders', ['n' => 1]); return 'ok'; })->name('orders.index');",
      "Route::get('/boom', fn () => throw new RuntimeException('Boom'));",
    ].join('\n'),
  );
  const bootstrap = path.join(root, 'bootstrap', 'app.php');
  writeFileSync(
    bootstrap,
    readFileSync(bootstrap, 'utf8').replace(
      'return Application::configure(basePath: dirname(__DIR__))',
      "return Application::configure(basePath: dirname(__DIR__))\n    ->withRouting(web: __DIR__.'/../routes/web.php')",
    ),
  );
  // Review of #359, blocker 3: the copy brings whatever bootstrap/cache files the loader's runs left in the fixture.
  for (const name of readdirSync(path.join(root, 'bootstrap', 'cache')))
    if (name.endsWith('.php')) rmSync(path.join(root, 'bootstrap', 'cache', name));
  return root;
}

describe.skipIf(!ready)('the hook on a real Laravel', () => {
  it('records the request’s route, status, query and log, and an exception still reported, writing nothing in the project', async () => {
    const root = await app();
    const dataDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-capture-laravel-')));
    dirs.push(dataDir);
    await installCapturePhp(dataDir);
    const php = (await verifiedCapturePhp(dataDir))!;
    const hook: CaptureHook = { ...php, spoolDir: path.join(dataDir, 'capture', 'sites', 'site-1', 'spool') };
    const port = await freePort();
    const plan = withCaptureHook(
      {
        argv: [usablePhp()!, 'artisan', 'serve'],
        baseEnv: {},
        env: {},
        cwd: root,
        preferredPort: port,
        readiness: 'port',
        readyWithinMs: 30_000,
        runtime: null,
      },
      { key: 'web', origin: 'detected', argv: ['{php}', 'artisan', 'serve'] },
      { kind: 'laravel', docroot: 'public' },
      root,
      hook,
      process.platform,
    );
    const server = spawn(
      plan.argv[0]!,
      plan.argv.slice(1).map((arg) => arg.replace('{port}', String(port))),
      {
        cwd: plan.cwd,
        env: {
          PATH: process.env['PATH'] ?? '',
          ...plan.env,
          APP_KEY: 'base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
          SESSION_DRIVER: 'array',
          LOG_CHANNEL: 'single',
        },
        stdio: 'ignore',
      },
    );
    servers.push(server);
    const get = (url: string) =>
      fetch(`http://127.0.0.1:${port}${url}`, { headers: { 'X-Request-Id': ROUTER_ID } });
    let answered: Response | null = null;
    for (let tries = 0; tries < 100 && answered === null; tries += 1)
      answered = await get('/orders').catch(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return null;
      });
    expect(answered?.status).toBe(200);
    expect((await get('/boom')).status).toBe(500);

    const lines = (): SpoolLine[] =>
      existsSync(hook.spoolDir)
        ? readdirSync(hook.spoolDir).flatMap(
            (name) => readSpool(readFileSync(path.join(hook.spoolDir, name), 'utf8')).records,
          )
        : [];
    let records: SpoolLine[] = [];
    for (let tries = 0; tries < 50 && records.length < 2; tries += 1) {
      records = lines();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const orders = records.find((record) => record.path === '/orders')!;
    expect(orders).toMatchObject({
      requestId: ROUTER_ID,
      status: 200,
      route: { name: 'orders.index', uri: '/orders' },
    });
    expect(orders.queries).toContainEqual(
      expect.objectContaining({
        sql: 'select ? as one',
        bindings: [1],
        origin: { file: 'routes/web.php', line: 5 },
      }),
    );
    expect(orders.logs).toContainEqual(
      expect.objectContaining({ level: 'warning', message: 'Listed orders' }),
    );
    const boom = records.find((record) => record.path === '/boom')!;
    expect(boom.status).toBe(500);
    expect(boom.exceptions[0]).toMatchObject({ class: 'RuntimeException', message: 'Boom' });
    // The handler still reported it, into the app's own log.
    expect(readFileSync(path.join(root, 'storage', 'logs', 'laravel.log'), 'utf8')).toContain('Boom');
    expect(
      readdirSync(path.join(root, 'bootstrap', 'cache')).filter((name) => name.endsWith('.php')),
    ).toEqual([]);
  });
});
