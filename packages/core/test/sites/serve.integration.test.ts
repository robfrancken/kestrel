import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Site } from '@suite/contracts';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { savedGrantsOf } from '#core/files';
import { discoverRuntimes } from '#core/runtimes';
import { silentLogger, startCore, type CoreHandle } from '#core/index';

// Local sites design §12, core integration (SITES-3, SITES-5): real processes from the `plain` (public/index.php) and
// `node` (server.mjs) fixtures. A site answers HTTP on its port; `kill -9` restarts it; five crashes are a crash loop;
// closing the core leaves no process group; a new core re-adopts what is still running and refuses a pid that is now
// another program. Needs a usable PHP (and Node with npm for the Node cases); POSIX only for the signals.

const FIXTURES = path.join(import.meta.dirname, 'fixtures');
const posix = process.platform !== 'win32';
const { php, node } = await discoverRuntimes();
const hasPhp = php.some((runtime) => runtime.usable);
const hasNode = node.some((runtime) => runtime.usable);

const dirs: string[] = [];
const cores: CoreHandle[] = [];
afterEach(() => {
  for (const core of cores.splice(0)) core.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const temp = (prefix: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

/** A core on `dataDir` (the SQLite store), with its own range of ports so suites running at once never meet. */
function boot(
  dataDir: string,
  settings: { stopOnQuit?: boolean; basePort: number },
): { core: CoreHandle; client: CoreClient } {
  const core = startCore({
    parentPort: null,
    paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
    logger: silentLogger,
    validateResults: true,
  });
  cores.push(core);
  core.services.store.settings.set('sites.basePort', settings.basePort);
  // Its own router port too (WP 13.9b), the last of its range, so suites running at once never meet on 8180.
  core.services.store.settings.set('sites.routerPort', settings.basePort + 99);
  core.services.store.settings.set('sites.stopOnQuit', settings.stopOnQuit ?? true);
  const [transport, server] = createMemoryPair();
  core.connect(server);
  return { core, client: createCoreClient(transport, { windowId: 'w1', validateResults: true }) };
}

const basePort = () => 30_000 + Math.floor(Math.random() * 300) * 100;

/** A copy of a fixture folder, chosen by the user for the site. */
async function siteFolder(
  core: CoreHandle,
  fixture: string,
  files: Record<string, string> = {},
): Promise<string> {
  const dir = path.join(temp('suite-sites-it-'), fixture);
  cpSync(path.join(FIXTURES, fixture), dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
  await savedGrantsOf(core.services).grant('project', [dir]);
  return dir;
}

async function until<T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  timeoutMs = 15_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out; last value: ${JSON.stringify(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const running = (client: CoreClient, siteId: string, key = 'web') =>
  until(
    () => client.sites.get({ siteId }),
    (site: Site) => site.runtime.processes[key]?.state === 'running',
  );

const groupGone = (pid: number) => {
  try {
    process.kill(-pid, 0);
    return false;
  } catch {
    return true;
  }
};

describe.skipIf(!hasPhp)('local sites with real processes', () => {
  it('serves a plain PHP folder on its port and logs its requests', async () => {
    const { core, client } = boot(temp('suite-sites-data-'), { basePort: basePort() });
    const site = await client.sites.create({ rootPath: await siteFolder(core, 'plain') });
    await client.sites.start({ siteId: site.id });
    const { directUrl: url } = await running(client, site.id);
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await (await fetch(url!)).text()).toBe('plain ok');
    const page = await until(
      () => client.sites.logs.read({ siteId: site.id, process: 'web' }),
      (read) => read.lines.some((line) => / GET \/$|GET \/ /.test(line.text)),
    );
    expect(page.lines[0]?.text).toMatch(/^— started /);
    await client.sites.stop({ siteId: site.id });
    await expect(fetch(url!)).rejects.toThrow();
  });

  // Sites Phase 2 plan §3.2 (WP 13.9b): the router starts with the site and forwards by Host to its port.
  it('answers through the router by Host, and gives the site the router URL while it listens', async () => {
    const port = basePort();
    const routerPort = port + 99;
    const { core, client } = boot(temp('suite-sites-data-'), { basePort: port });
    const site = await client.sites.create({ rootPath: await siteFolder(core, 'plain') });
    // As a window: it reads the site again only when told it changed, so it must be told when the router starts
    // listening after the site does (dev run 2026-11-15, SITES-5: the header kept the direct URL).
    let shown: string | null = null;
    client.on('sites.changed', ({ siteId }) => {
      if (siteId === site.id) void client.sites.get({ siteId }).then((current) => (shown = current.url));
    });
    await client.sites.start({ siteId: site.id });
    const served = await until(
      () => client.sites.get({ siteId: site.id }),
      (current: Site) => current.url?.endsWith(`.localhost:${routerPort}`) ?? false,
    );
    expect(served.url).toBe(`http://${site.slug}.localhost:${routerPort}`);
    await until(
      () => Promise.resolve(shown),
      (url) => url === served.url,
    );
    expect(served.directUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const viaRouter = (host: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = request(
          { host: '127.0.0.1', port: routerPort, path: '/', headers: { Host: host } },
          (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk: string) => (body += chunk));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
          },
        );
        req.on('error', reject);
        req.end();
      });
    expect(await viaRouter(`${site.slug}.localhost:${routerPort}`)).toEqual({
      status: 200,
      body: 'plain ok',
    });
    expect((await viaRouter(`elsewhere.localhost:${routerPort}`)).status).toBe(404);
    await client.sites.stop({ siteId: site.id });
    expect((await viaRouter(`${site.slug}.localhost:${routerPort}`)).status).toBe(503);
  });

  it.skipIf(!posix)('restarts the web process after kill -9', async () => {
    const { core, client } = boot(temp('suite-sites-data-'), { basePort: basePort() });
    const site = await client.sites.create({ rootPath: await siteFolder(core, 'plain') });
    await client.sites.start({ siteId: site.id });
    const before = (await running(client, site.id)).runtime.processes.web!;
    process.kill(before.pid!, 'SIGKILL');
    const after = await until(
      () => client.sites.get({ siteId: site.id }),
      (current) =>
        current.runtime.processes.web?.state === 'running' && current.runtime.processes.web.restarts === 1,
    );
    expect(after.runtime.processes.web?.pid).not.toBe(before.pid);
    expect(await (await fetch(after.directUrl!)).text()).toBe('plain ok');
    await client.sites.stop({ siteId: site.id });
  });

  it.skipIf(!posix)('leaves no process group behind when the core closes', async () => {
    const { core, client } = boot(temp('suite-sites-data-'), { basePort: basePort() });
    const site = await client.sites.create({ rootPath: await siteFolder(core, 'plain') });
    await client.sites.start({ siteId: site.id });
    const pid = (await running(client, site.id)).runtime.processes.web!.pid!;
    core.close();
    cores.splice(cores.indexOf(core), 1);
    await until(() => Promise.resolve(groupGone(pid)), Boolean, 5000);
  });

  it.skipIf(!posix)(
    're-adopts what still runs after a relaunch, and refuses a pid that is another program',
    async () => {
      const dataDir = temp('suite-sites-data-');
      const port = basePort();
      const first = boot(dataDir, { basePort: port, stopOnQuit: false });
      const site = await first.client.sites.create({ rootPath: await siteFolder(first.core, 'plain') });
      await first.client.sites.start({ siteId: site.id });
      const { pid } = (await running(first.client, site.id)).runtime.processes.web!;
      // Long enough for the supervisor to read the process's identity once it answered.
      await new Promise((resolve) => setTimeout(resolve, 500));
      first.core.close();
      cores.splice(cores.indexOf(first.core), 1);

      const second = boot(dataDir, { basePort: port });
      const adopted = await second.client.sites.get({ siteId: site.id });
      expect(adopted.runtime.processes.web).toMatchObject({ state: 'running', pid });
      expect(await (await fetch(adopted.directUrl!)).text()).toBe('plain ok');
      await second.client.sites.stop({ siteId: site.id });
      await until(() => Promise.resolve(groupGone(pid!)), Boolean, 5000);

      // A pid that belongs to someone else now: its row goes, and it is not killed.
      const other = spawn('sleep', ['30'], { stdio: 'ignore' });
      try {
        second.core.services.store.siteProcesses.put({
          siteId: site.id,
          processKey: 'web',
          pid: other.pid!,
          startedAt: new Date().toISOString(),
          program: '/usr/bin/php',
          port: null,
          logPath: path.join(dataDir, 'web.log'),
          stopRequested: true,
        });
        second.core.close();
        cores.splice(cores.indexOf(second.core), 1);
        const third = boot(dataDir, { basePort: port });
        expect((await third.client.sites.get({ siteId: site.id })).runtime.processes.web?.state).toBe(
          'stopped',
        );
        expect(third.core.services.store.siteProcesses.list()).toEqual([]);
        expect(other.exitCode).toBeNull();
        expect(() => process.kill(other.pid!, 0)).not.toThrow();
      } finally {
        other.kill();
      }
    },
  );
});

describe.skipIf(!hasNode)('a Node site with real processes', () => {
  it("serves a Node folder's dev script on the PORT it is given", async () => {
    const { core, client } = boot(temp('suite-sites-data-'), { basePort: basePort() });
    const site = await client.sites.create({ rootPath: await siteFolder(core, 'node') });
    expect(site).toMatchObject({ kind: 'node', processes: [{ key: 'dev', readiness: 'port' }] });
    await client.sites.start({ siteId: site.id });
    const { url } = await running(client, site.id, 'dev');
    expect(await (await fetch(url!)).text()).toBe('node ok');
    await client.sites.stop({ siteId: site.id });
  });

  it('gives up after five exits within two minutes: a crash loop', { timeout: 60_000 }, async () => {
    const { core, client } = boot(temp('suite-sites-data-'), { basePort: basePort() });
    const rootPath = await siteFolder(core, 'node', { 'server.mjs': 'process.exit(3);\n' });
    const site = await client.sites.create({ rootPath });
    await client.sites.start({ siteId: site.id });
    const crashed = await until(
      () => client.sites.get({ siteId: site.id }),
      (current) => current.runtime.processes.dev?.state === 'crashed',
      45_000,
    );
    expect(crashed.runtime.processes.dev).toMatchObject({ problem: 'crashLoop', restarts: 4 });
  });
});
