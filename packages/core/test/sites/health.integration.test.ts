import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { APP_LOG, type CoreEvents } from '@suite/contracts';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { savedGrantsOf } from '#core/files';
import { silentLogger, startCore, type CoreHandle } from '#core/index';
import { fakeMain } from '../runtime/fakes';

// Local sites design §10.4 (WP 13.9c, SITES-13), on a real core: the health ladder in its order, `.env` from
// `.env.example`, the Laravel log read beside the processes and never cleared, and a fix task that runs once beside
// the site's processes, never counting in its state and never restarted. Check migrations needs a real PHP: its one
// test here (a second press joins the running check) is skipped without one.

const cores: CoreHandle[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const core of cores.splice(0)) core.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const temp = () => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-health-it-')));
  dirs.push(dir);
  return dir;
};

const hasTool = (tool: string, flag: string) => {
  try {
    execFileSync(tool, [flag], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const hasNpm = hasTool('npm', '--version');
const hasPhp = hasTool('php', '-v');

function boot() {
  const dataDir = temp();
  const main = fakeMain();
  const core = startCore({
    parentPort: null,
    paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
    logger: silentLogger,
    main: main.main,
    validateResults: true,
  });
  cores.push(core);
  const [transport, port] = createMemoryPair();
  core.connect(port);
  const client = createCoreClient(transport, { windowId: 'w1', validateResults: true });
  return { core, client };
}

function write(root: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
}

async function siteIn(core: CoreHandle, client: CoreClient, files: Record<string, string>) {
  const root = temp();
  write(root, files);
  await savedGrantsOf(core.services).grant('project', [root]);
  return { root, site: await client.sites.create({ rootPath: root }) };
}

const LARAVEL = {
  artisan: '',
  'composer.json': JSON.stringify({ require: { 'laravel/framework': '^12.0' } }),
  'public/index.php': '<?php',
  'vendor/autoload.php': '<?php',
};

function stateWhere(
  client: CoreClient,
  siteId: string,
  predicate: (payload: CoreEvents['sites.state']) => boolean,
): Promise<CoreEvents['sites.state']> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for sites.state')), 30_000);
    const off = client.on('sites.state', (payload) => {
      if (payload.siteId !== siteId || !predicate(payload)) return;
      clearTimeout(timer);
      off();
      resolve(payload);
    });
  });
}

describe('the health ladder on a real core', () => {
  // WP 13.15b (sites Phase 3 plan §3.1.3): the install actions take the ladder's own pick from the manifest, never a
  // version from the renderer. With no build for this computer that serves the site, there is nothing to install, and
  // nothing is downloaded.
  it('offers no PHP install when no build for this computer serves the site, and fixCheck refuses one', async () => {
    const { core, client } = boot();
    const { site } = await siteIn(core, client, {
      ...LARAVEL,
      'composer.json': JSON.stringify({ require: { php: '^9.0', 'laravel/framework': '^12.0' } }),
    });
    const rows = await client.sites.checks({ siteId: site.id });
    expect(rows.find((row) => row.id === 'php')).toMatchObject({ action: null });
    await expect(client.sites.fixCheck({ siteId: site.id, action: 'installPhp' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notAvailableHere' },
    });
    expect(await client.sites.managed.list({})).not.toContainEqual(
      expect.objectContaining({ state: 'installing' }),
    );
  });

  it('flags an empty APP_KEY, and copies .env.example only while there is no .env', async () => {
    const { core, client } = boot();
    const { root, site } = await siteIn(core, client, {
      ...LARAVEL,
      '.env.example': 'APP_NAME=shop\nAPP_KEY=\n',
    });
    const before = await client.sites.checks({ siteId: site.id });
    expect(before.map((row) => row.id)).toEqual([
      'folder',
      'windowsPath',
      'php',
      'node',
      'vendor',
      'nodeModules',
      'env',
      'appKey',
      'appUrl',
      ...before.filter((row) => row.id === 'port').map(() => 'port'),
      'router',
      'localhostNames',
      'database',
      'migrations',
      'processes',
    ]);
    expect(before.find((row) => row.id === 'env')).toMatchObject({
      problem: 'envMissing',
      action: 'prepareEnv',
    });
    expect(before.find((row) => row.id === 'migrations')?.state).toBe('skipped');

    // The rung offers prepareEnv, whose key:generate needs a real PHP; copyEnvExample, still answered, copies alone.
    expect(await client.sites.fixCheck({ siteId: site.id, action: 'copyEnvExample' })).toEqual({
      process: null,
    });
    expect(readFileSync(path.join(root, '.env'), 'utf8')).toBe('APP_NAME=shop\nAPP_KEY=\n');
    const after = await client.sites.checks({ siteId: site.id });
    expect(after.find((row) => row.id === 'env')?.state).toBe('ok');
    expect(after.find((row) => row.id === 'appKey')).toMatchObject({
      problem: 'appKeyMissing',
      action: null,
    });

    writeFileSync(path.join(root, '.env'), 'APP_NAME=mine\n');
    await expect(client.sites.fixCheck({ siteId: site.id, action: 'copyEnvExample' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(readFileSync(path.join(root, '.env'), 'utf8')).toBe('APP_NAME=mine\n');
  });

  it('reads the Laravel log beside the processes, and never clears it', async () => {
    const { core, client } = boot();
    const { root, site } = await siteIn(core, client, {
      ...LARAVEL,
      'storage/logs/laravel.log': '[2026-10-23 09:00:00] local.ERROR: boom\n',
    });
    const page = await client.sites.logs.read({ siteId: site.id, process: APP_LOG });
    expect(page.lines.map((line) => line.text)).toEqual(['[2026-10-23 09:00:00] local.ERROR: boom']);
    await expect(client.sites.logs.clear({ siteId: site.id, process: APP_LOG })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'readOnlyLog' },
    });
    expect(readFileSync(path.join(root, 'storage', 'logs', 'laravel.log'), 'utf8')).toContain('boom');
  });

  it('refuses a fix the site has nothing for, before asking anything', async () => {
    const { core, client } = boot();
    const { site } = await siteIn(core, client, LARAVEL);
    await expect(client.sites.fixCheck({ siteId: site.id, action: 'packagesInstall' })).rejects.toMatchObject(
      {
        code: 'INVALID_INPUT',
      },
    );
  });

  it.skipIf(!hasNpm)('runs the frozen install once as task-packages, beside the processes', async () => {
    const { core, client } = boot();
    const { site } = await siteIn(core, client, {
      'package.json': JSON.stringify({ name: 'shop', version: '1.0.0', scripts: { dev: 'node server.mjs' } }),
      'package-lock.json': JSON.stringify({
        name: 'shop',
        version: '1.0.0',
        lockfileVersion: 3,
        requires: true,
        packages: { '': { name: 'shop', version: '1.0.0' } },
      }),
    });
    const checks = await client.sites.checks({ siteId: site.id });
    expect(checks.find((row) => row.id === 'nodeModules')).toMatchObject({ action: 'packagesInstall' });
    // npm ci with nothing to install: never the network.
    const saved = { ...process.env };
    Object.assign(process.env, {
      npm_config_offline: 'true',
      npm_config_audit: 'false',
      npm_config_fund: 'false',
    });
    try {
      const done = stateWhere(
        client,
        site.id,
        (payload) => payload.runtime.processes['task-packages']?.state === 'stopped',
      );
      expect(await client.sites.fixCheck({ siteId: site.id, action: 'packagesInstall' })).toEqual({
        process: 'task-packages',
      });
      const { runtime } = await done;
      expect(runtime.state).toBe('stopped');
      expect(runtime.processes['task-packages']).toMatchObject({ exitCode: 0, restarts: 0, pid: null });
    } finally {
      process.env = saved;
    }
    const log = await client.sites.logs.read({ siteId: site.id, process: 'task-packages' });
    expect(log.lines[0]?.text).toMatch(/^— started /);
    expect((await client.sites.get({ siteId: site.id })).runtime.processes['task-packages']?.state).toBe(
      'stopped',
    );
  });

  it.skipIf(!hasPhp)(
    'joins a second Check migrations to the running one: one PHP process, one count',
    async () => {
      const { core, client } = boot();
      const { root, site } = await siteIn(core, client, {
        ...LARAVEL,
        // Stands in for `artisan migrate:status`: says it ran, then reports one pending migration.
        artisan:
          "<?php file_put_contents(__DIR__ . '/runs.txt', 'x', FILE_APPEND); usleep(800000);" +
          ' echo "  2024_01_01_000000_create_jobs_table ........ Pending\\n";',
      });
      const [first, second] = await Promise.all([
        client.sites.checks({ siteId: site.id, migrations: true }),
        client.sites.checks({ siteId: site.id, migrations: true }),
      ]);
      expect(readFileSync(path.join(root, 'runs.txt'), 'utf8')).toBe('x');
      const migrations = first.find((row) => row.id === 'migrations');
      expect(migrations).toMatchObject({ state: 'warning', problem: 'migrationsPending' });
      expect(second.find((row) => row.id === 'migrations')).toEqual(migrations);
    },
  );
});
