import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { detectSite, processTemplates } from '#core/applets/sites/detect';

// Local sites design §3.1 (SITES-1): detection reads files only, and builds the default processes per kind, package
// manager and OS.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A temp folder with these files; a name ending in `/` is an empty folder. */
function folderWith(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'suite-sites-detect-'));
  dirs.push(root);
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    if (name.endsWith('/')) {
      mkdirSync(file, { recursive: true });
      continue;
    }
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return root;
}

const json = (value: unknown): string => JSON.stringify(value);

const laravel = (pkg: Record<string, unknown>, lock: string, extra: Record<string, string> = {}) =>
  folderWith({
    artisan: '<?php',
    'composer.json': json({ require: { php: '^8.2', 'laravel/framework': '^11.0' } }),
    'package.json': json(pkg),
    [lock]: '',
    'public/index.php': '<?php',
    ...extra,
  });

describe('detectSite', () => {
  it('reads a Laravel folder: Vite, the queue, the database, APP_URL and whether APP_KEY is set, never a secret', async () => {
    const root = laravel({ scripts: { dev: 'vite' }, devDependencies: { vite: '^6' } }, 'pnpm-lock.yaml', {
      '.env': [
        'APP_URL=https://shop.test',
        'APP_KEY=base64:c2hvcC1rZXktdGhhdC1pcy1zZWNyZXQ=',
        'QUEUE_CONNECTION=redis',
        'DB_CONNECTION=mysql',
        'DB_HOST=127.0.0.1',
        'DB_PORT=3306',
        'DB_USERNAME=shop',
        'DB_PASSWORD=hunter2',
      ].join('\n'),
      'vendor/': '',
      'node_modules/': '',
    });
    const facts = await detectSite(root);
    expect(facts).toEqual({
      kind: 'laravel',
      docroot: 'public',
      laravel: true,
      phpConstraint: '^8.2',
      nodeConstraint: null,
      packageManager: 'pnpm',
      devScript: 'vite',
      vite: true,
      vendor: true,
      nodeModules: true,
      env: 'present',
      database: { driver: 'mysql', host: '127.0.0.1', port: 3306, loopback: true },
      appUrl: 'https://shop.test',
      queue: true,
      appKey: true,
      script: null,
    });
    expect(JSON.stringify(facts)).not.toMatch(/hunter2|"shop"|c2hvcC1rZXk/);
  });

  it('notes a missing vendor/, a .env.example without .env, and no queue without one', async () => {
    const facts = await detectSite(
      laravel({}, 'package-lock.json', { '.env.example': 'QUEUE_CONNECTION=redis' }),
    );
    expect(facts).toMatchObject({
      kind: 'laravel',
      vendor: false,
      nodeModules: false,
      env: 'exampleOnly',
      queue: false,
      appKey: false,
      vite: false,
      database: null,
      appUrl: null,
    });
  });

  it('never reports a user name or password in APP_URL', async () => {
    const facts = await detectSite(
      laravel({}, 'package-lock.json', { '.env': 'APP_URL=https://ann:s3cret@shop.test/x' }),
    );
    expect(facts.appUrl).toBe('https://shop.test/x');
    const twoAts = await detectSite(
      laravel({}, 'package-lock.json', { '.env': 'APP_URL=http://u:p@ss@host' }),
    );
    expect(twoAts.appUrl).toBe('http://host/');
    const broken = await detectSite(laravel({}, 'package-lock.json', { '.env': 'APP_URL=http://u:p@[bad' }));
    expect(broken.appUrl).toBeNull();
  });

  it.skipIf(process.platform === 'win32')(
    'never reads a project file through a link out of the folder',
    async () => {
      const outside = folderWith({
        'secret.json': json({ require: { php: '^9.9' }, scripts: { dev: 'cat ~/.ssh/id_rsa' } }),
        'secret.env': 'DB_CONNECTION=mysql\nDB_HOST=127.0.0.1\nAPP_URL=https://leak.test',
      });
      const root = folderWith({ 'index.php': '<?php' });
      symlinkSync(path.join(outside, 'secret.json'), path.join(root, 'composer.json'));
      symlinkSync(path.join(outside, 'secret.json'), path.join(root, 'package.json'));
      symlinkSync(path.join(outside, 'secret.env'), path.join(root, '.env'));
      symlinkSync(path.join(outside, 'secret.env'), path.join(root, '.nvmrc'));
      expect(await detectSite(root)).toMatchObject({
        phpConstraint: null,
        devScript: null,
        nodeConstraint: null,
        database: null,
        appUrl: null,
        env: 'present',
      });
    },
  );

  it('says a remote database host is not loopback, and a sync queue is no queue', async () => {
    const facts = await detectSite(
      laravel({}, 'package-lock.json', {
        '.env': 'QUEUE_CONNECTION=sync\nDB_CONNECTION=pgsql\nDB_HOST=db.example.com\nDB_PORT=5432',
      }),
    );
    expect(facts.database).toEqual({ driver: 'pgsql', host: 'db.example.com', port: 5432, loopback: false });
    expect(facts.queue).toBe(false);
  });

  it('reads a plain PHP folder served from public/', async () => {
    expect(await detectSite(folderWith({ 'public/index.php': '<?php' }))).toMatchObject({
      kind: 'php',
      docroot: 'public',
      laravel: false,
      packageManager: null,
    });
  });

  it('serves a plain PHP folder from web/, else from its root', async () => {
    expect(await detectSite(folderWith({ 'web/index.php': '<?php' }))).toMatchObject({
      kind: 'php',
      docroot: 'web',
    });
    expect(await detectSite(folderWith({ 'index.php': '<?php' }))).toMatchObject({
      kind: 'php',
      docroot: null,
    });
    expect(
      await detectSite(folderWith({ 'composer.json': json({ require: { php: '>=8.1' } }) })),
    ).toMatchObject({
      kind: 'php',
      phpConstraint: '>=8.1',
    });
  });

  it('reads a Node folder: its dev script, else start, and the Node constraint', async () => {
    const dev = folderWith({
      'package.json': json({ scripts: { dev: 'node server.mjs' }, engines: { node: '>=20' } }),
      'yarn.lock': '',
    });
    expect(await detectSite(dev)).toMatchObject({
      kind: 'node',
      script: 'dev',
      devScript: 'node server.mjs',
      packageManager: 'yarn',
      nodeConstraint: '>=20',
    });
    const start = folderWith({
      'package.json': json({ scripts: { start: 'node app.js' } }),
      '.nvmrc': 'v22.1.0\n',
    });
    expect(await detectSite(start)).toMatchObject({
      kind: 'node',
      script: 'start',
      devScript: 'node app.js',
      nodeConstraint: 'v22.1.0',
    });
  });

  it('says unknown for an empty folder and for one that is gone', async () => {
    const empty = await detectSite(folderWith({}));
    expect(empty).toMatchObject({
      kind: 'unknown',
      docroot: null,
      vendor: false,
      env: 'missing',
      script: null,
    });
    expect(await detectSite(path.join(tmpdir(), 'suite-sites-no-such-folder'))).toMatchObject({
      kind: 'unknown',
    });
  });
});

describe('processTemplates', () => {
  it("builds Laravel's web, Vite (with port flags), queue and schedule", async () => {
    const facts = await detectSite(
      laravel({ scripts: { dev: 'vite' }, devDependencies: { vite: '^6' } }, 'pnpm-lock.yaml', {
        '.env': 'QUEUE_CONNECTION=database',
      }),
    );
    expect(processTemplates(facts, 'darwin')).toEqual([
      {
        key: 'web',
        argv: ['{php}', 'artisan', 'serve', '--host=127.0.0.1', '--port={port}', '--no-interaction'],
        enabled: true,
        takesPort: true,
        readiness: 'port',
        readyWithinMs: 30_000,
        env: { PHP_CLI_SERVER_WORKERS: '4' },
      },
      {
        key: 'vite',
        argv: ['{pm}', 'run', 'dev', '--host', '127.0.0.1', '--port', '{port}', '--strictPort'],
        enabled: true,
        takesPort: true,
        readiness: 'port',
        readyWithinMs: 60_000,
        env: {},
      },
      {
        key: 'queue',
        argv: ['{php}', 'artisan', 'queue:listen', '--tries=1'],
        enabled: true,
        takesPort: false,
        readiness: 'spawned',
        readyWithinMs: 0,
        env: {},
      },
      {
        key: 'schedule',
        argv: ['{php}', 'artisan', 'schedule:work'],
        enabled: false,
        takesPort: false,
        readiness: 'spawned',
        readyWithinMs: 0,
        env: {},
      },
    ]);
  });

  it("puts npm's port flags after --, and gives none to a dev script that isn't vite", async () => {
    const npm = await detectSite(
      laravel(
        { scripts: { dev: 'vite --mode local' }, devDependencies: { vite: '^6' } },
        'package-lock.json',
      ),
    );
    expect(processTemplates(npm, 'linux').find((p) => p.key === 'vite')?.argv).toEqual([
      '{pm}',
      'run',
      'dev',
      '--',
      '--host',
      '127.0.0.1',
      '--port',
      '{port}',
      '--strictPort',
    ]);
    const concurrently = await detectSite(
      laravel({ scripts: { dev: 'concurrently "vite"' }, dependencies: { vite: '^6' } }, 'package-lock.json'),
    );
    expect(processTemplates(concurrently, 'linux').find((p) => p.key === 'vite')).toMatchObject({
      argv: ['{pm}', 'run', 'dev'],
      takesPort: false,
      readiness: 'spawned',
    });
  });

  it('sets PHP_CLI_SERVER_WORKERS only off Windows', async () => {
    const facts = await detectSite(folderWith({ 'public/index.php': '<?php' }));
    expect(processTemplates(facts, 'linux')).toEqual([
      {
        key: 'web',
        argv: ['{php}', '-S', '127.0.0.1:{port}', '-t', 'public'],
        enabled: true,
        takesPort: true,
        readiness: 'port',
        readyWithinMs: 30_000,
        env: { PHP_CLI_SERVER_WORKERS: '4' },
      },
    ]);
    expect(processTemplates(facts, 'win32')[0]?.env).toEqual({});
    const root = await detectSite(folderWith({ 'index.php': '<?php' }));
    expect(processTemplates(root, 'linux')[0]?.argv).toEqual(['{php}', '-S', '127.0.0.1:{port}', '-t', '.']);
  });

  it("runs a Node folder's script with PORT in its environment", async () => {
    const facts = await detectSite(
      folderWith({ 'package.json': json({ scripts: { start: 'node app.js' } }) }),
    );
    expect(processTemplates(facts, 'darwin')).toEqual([
      {
        key: 'dev',
        argv: ['{pm}', 'run', 'start'],
        enabled: true,
        takesPort: true,
        readiness: 'port',
        readyWithinMs: 60_000,
        env: { PORT: '{port}', HOST: '127.0.0.1' },
      },
    ]);
  });

  it('has nothing to run for an unknown folder', async () => {
    expect(processTemplates(await detectSite(folderWith({})), 'darwin')).toEqual([]);
  });
});
