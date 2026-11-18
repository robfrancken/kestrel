import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Site, SiteCheck, SiteProcess, SiteProcessRuntime } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { commandFor } from '#core/applets/sites/argv';
import { siteChecks, type CheckProbes, type LadderInputs } from '#core/applets/sites/checks';
import type { SiteFacts } from '#core/applets/sites/detect';
import { localhostNamesCheck, RESOLVER_CHECK_NAME } from '#core/applets/sites/health/localhost';
import { migrationStatus } from '#core/applets/sites/health/migrations';
import { wslPath } from '#core/applets/sites/health/wsl';

// Local sites design §10.4 (SITES-13): the health ladder's rows in SITE_CHECK_IDS order, each with at most one action,
// the `*.localhost` lookup once per core, and `artisan migrate:status` reduced to a count within 15 s.

const runtime = (state: SiteProcessRuntime['state'], port: number | null = null): SiteProcessRuntime => ({
  state,
  pid: state === 'running' ? 4242 : null,
  port,
  since: null,
  restarts: 0,
  exitCode: null,
  problem: null,
  logPath: '/data/sites/s1/logs/web.log',
});

const proc = (key: string, preferredPort: number | null, enabled = true): SiteProcess => ({
  key,
  argv: ['php', 'artisan', 'serve'],
  enabled,
  preferredPort,
  origin: 'detected',
  readiness: preferredPort === null ? 'spawned' : 'port',
});

const PHP = {
  binary: '/usr/bin/php',
  version: '8.4.3',
  source: 'path',
  wrapper: null,
  usable: true,
} as const;
const NODE = {
  binary: '/usr/bin/node',
  version: '22.1.0',
  source: 'path',
  wrapper: null,
  usable: true,
} as const;

function laravelSite(states: Record<string, SiteProcessRuntime['state']> = {}): Site {
  const processes = [proc('web', 8200), proc('vite', 8201), proc('queue', null, false)];
  const runtimes = Object.fromEntries(
    processes.map((p) => [
      p.key,
      runtime(states[p.key] ?? 'stopped', states[p.key] === 'running' ? 8200 : null),
    ]),
  );
  const running = Object.values(runtimes).filter((r) => r.state === 'running').length;
  return {
    id: 's1',
    name: 'shop',
    slug: 'shop',
    rootPath: '/code/shop',
    projectId: null,
    environmentKey: null,
    kind: 'laravel',
    docroot: 'public',
    php: { setting: '', runtime: PHP, problem: null },
    node: { runtime: NODE, problem: null },
    processes,
    branch: null,
    url: null,
    directUrl: null,
    missing: false,
    runtime: {
      state: running === 0 ? 'stopped' : running === 2 ? 'running' : 'partial',
      processes: runtimes,
    },
    recipe: { state: 'absent', approval: 'notNeeded' },
    share: null,
    image: null,
  };
}

const facts = (patch: Partial<SiteFacts> = {}): SiteFacts => ({
  kind: 'laravel',
  docroot: 'public',
  laravel: true,
  phpConstraint: null,
  nodeConstraint: null,
  packageManager: 'npm',
  devScript: 'vite',
  vite: true,
  vendor: true,
  nodeModules: true,
  env: 'present',
  database: null,
  appUrl: null,
  appKey: true,
  queue: false,
  script: null,
  ...patch,
});

function inputs(patch: Partial<LadderInputs> = {}): LadderInputs {
  return {
    site: laravelSite(),
    facts: facts(),
    wslPath: null,
    router: { state: 'stopped', port: 8180 },
    migrations: null,
    installable: { php: null, node: null },
    ...patch,
  };
}

function probes(patch: Partial<CheckProbes> = {}): CheckProbes & { lookups: number } {
  const counted = {
    lookups: 0,
    answers: () => Promise.resolve(true),
    free: () => Promise.resolve(true),
    localhostNames: () => {
      counted.lookups += 1;
      return Promise.resolve(true);
    },
    ...patch,
  };
  return counted;
}

const rowOf = (rows: SiteCheck[], id: SiteCheck['id']) => rows.find((row) => row.id === id);

describe('the health ladder', () => {
  it('comes back in the ladder’s order, a port row per port-taking process', async () => {
    const rows = await siteChecks(inputs(), probes());
    expect(rows.map((row) => (row.process === null ? row.id : `${row.id}:${row.process}`))).toEqual([
      'folder',
      'windowsPath',
      'php',
      'node',
      'vendor',
      'nodeModules',
      'env',
      'appKey',
      'appUrl',
      'trustProxies', // skipped until WP 13.18
      'port:web',
      'port:vite',
      'router',
      'localhostNames',
      'database',
      'migrations',
      'processes',
    ]);
  });

  it('flags an empty APP_KEY with no action: {brand} never writes the .env itself', async () => {
    const rows = await siteChecks(inputs({ facts: facts({ appKey: false }) }), probes());
    expect(rowOf(rows, 'appKey')).toMatchObject({ state: 'problem', problem: 'appKeyMissing', action: null });
    expect(rowOf(await siteChecks(inputs(), probes()), 'appKey')).toMatchObject({ state: 'ok' });
    const noEnv = await siteChecks(inputs({ facts: facts({ env: 'missing', appKey: false }) }), probes());
    expect(rowOf(noEnv, 'appKey')?.state).toBe('skipped');
  });

  it('offers prepareEnv (the .env and its key) only when a .env.example is there to copy', async () => {
    const example = await siteChecks(inputs({ facts: facts({ env: 'exampleOnly' }) }), probes());
    expect(rowOf(example, 'env')).toMatchObject({
      state: 'problem',
      problem: 'envMissing',
      action: 'prepareEnv',
    });
    const none = await siteChecks(inputs({ facts: facts({ env: 'missing' }) }), probes());
    expect(rowOf(none, 'env')).toMatchObject({ state: 'problem', problem: 'envMissing', action: null });
  });

  it('offers composer install for vendor/, and the frozen install only with a lockfile', async () => {
    const rows = await siteChecks(inputs({ facts: facts({ vendor: false, nodeModules: false }) }), probes());
    expect(rowOf(rows, 'vendor')).toMatchObject({ problem: 'vendorMissing', action: 'composerInstall' });
    expect(rowOf(rows, 'nodeModules')).toMatchObject({
      problem: 'nodeModulesMissing',
      action: 'packagesInstall',
    });
    const unlocked = await siteChecks(
      inputs({ facts: facts({ nodeModules: false, packageManager: null }) }),
      probes(),
    );
    expect(rowOf(unlocked, 'nodeModules')).toMatchObject({ problem: 'nodeModulesMissing', action: null });
  });

  it('warns about a folder across the WSL boundary, and skips the rung where there is none', async () => {
    expect(rowOf(await siteChecks(inputs({ wslPath: true }), probes()), 'windowsPath')).toMatchObject({
      state: 'warning',
      problem: 'wslPath',
      action: null,
    });
    expect(rowOf(await siteChecks(inputs({ wslPath: false }), probes()), 'windowsPath')?.state).toBe('ok');
    expect(rowOf(await siteChecks(inputs(), probes()), 'windowsPath')?.state).toBe('skipped');
  });

  it('skips the router and the *.localhost lookup while the router isn’t listening', async () => {
    const probe = probes();
    const rows = await siteChecks(inputs(), probe);
    expect(rowOf(rows, 'router')?.state).toBe('skipped');
    expect(rowOf(rows, 'localhostNames')?.state).toBe('skipped');
    expect(probe.lookups).toBe(0);
  });

  it('shows the router’s port, a taken port, and whether *.localhost resolves', async () => {
    const listening = await siteChecks(
      inputs({ router: { state: 'listening', port: 8180 } }),
      probes({ localhostNames: () => Promise.resolve(false) }),
    );
    expect(rowOf(listening, 'router')).toMatchObject({ state: 'ok', values: { port: 8180 } });
    expect(rowOf(listening, 'localhostNames')).toMatchObject({
      state: 'warning',
      problem: 'localhostNotResolved',
    });
    const taken = await siteChecks(inputs({ router: { state: 'portInUse', port: 8180 } }), probes());
    expect(rowOf(taken, 'router')).toMatchObject({
      state: 'problem',
      problem: 'routerPortInUse',
      values: { port: 8180 },
    });
    expect(rowOf(taken, 'localhostNames')?.state).toBe('skipped');
    const failed = await siteChecks(inputs({ router: { state: 'failed', port: 8180 } }), probes());
    expect(rowOf(failed, 'router')).toMatchObject({
      state: 'warning',
      problem: null,
      values: { port: 8180 },
    });
  });

  it('shows the last Check migrations as a count only', async () => {
    const row = async (migrations: LadderInputs['migrations'], kind: Site['kind'] = 'laravel') =>
      rowOf(
        await siteChecks(inputs({ migrations, site: { ...laravelSite(), kind } }), probes()),
        'migrations',
      );
    expect(await row(null)).toMatchObject({ state: 'skipped' });
    expect(await row({ pending: 0 })).toMatchObject({ state: 'ok', values: { pending: 0 } });
    expect(await row({ pending: 3 })).toEqual({
      id: 'migrations',
      process: null,
      state: 'warning',
      problem: 'migrationsPending',
      values: { pending: 3 },
      action: null,
    });
    expect(await row({ exitCode: 1 })).toMatchObject({
      state: 'warning',
      problem: null,
      values: { exitCode: 1 },
    });
    expect(await row({ timedOut: true })).toMatchObject({
      state: 'warning',
      problem: null,
      values: { timeout: 15 },
    });
    expect(await row({ pending: 3 }, 'php')).toMatchObject({ state: 'skipped' });
  });

  it('names the enabled processes that aren’t running, and skips the rung while the site is stopped', async () => {
    expect(rowOf(await siteChecks(inputs(), probes()), 'processes')?.state).toBe('skipped');
    const partial = await siteChecks(inputs({ site: laravelSite({ web: 'running' }) }), probes());
    expect(rowOf(partial, 'processes')).toMatchObject({
      state: 'warning',
      problem: 'notRunning',
      values: { keys: 'vite' },
    });
    const all = await siteChecks(
      inputs({ site: laravelSite({ web: 'running', vite: 'running' }) }),
      probes(),
    );
    expect(rowOf(all, 'processes')?.state).toBe('ok');
  });
});

describe('the *.localhost lookup', () => {
  it('looks up one fixed name once per core, and again only when renewed', async () => {
    const asked: string[] = [];
    const check = localhostNamesCheck((name) => {
      asked.push(name);
      return Promise.resolve(true);
    });
    expect(await check()).toBe(true);
    expect(await check()).toBe(true);
    expect(asked).toEqual([RESOLVER_CHECK_NAME]);
    expect(RESOLVER_CHECK_NAME).toBe('resolver-check.localhost');
    await check(true);
    expect(asked).toHaveLength(2);
  });

  it('counts a failed lookup as not resolving', async () => {
    const check = localhostNamesCheck(() => Promise.reject(new Error('resolver gone')));
    expect(await check()).toBe(false);
  });
});

describe('the WSL path rung', () => {
  it('flags a Windows path into WSL, and a WSL path onto a Windows drive', () => {
    expect(wslPath('\\\\wsl$\\Ubuntu\\home\\me\\shop', 'win32', false)).toBe(true);
    expect(wslPath('\\\\wsl.localhost\\Ubuntu\\home\\me\\shop', 'win32', false)).toBe(true);
    expect(wslPath('C:\\code\\shop', 'win32', false)).toBe(false);
    expect(wslPath('/mnt/c/code/shop', 'linux', true)).toBe(true);
    expect(wslPath('/home/me/shop', 'linux', true)).toBe(false);
    expect(wslPath('/mnt/c/code/shop', 'linux', false)).toBeNull();
    expect(wslPath('/Users/me/shop', 'darwin', false)).toBeNull();
  });
});

describe('Check migrations', () => {
  const node = (script: string) => commandFor(process.execPath, ['-e', script], process.platform);
  const env = { PATH: process.env['PATH'] ?? '' };

  it('counts the Pending lines and keeps nothing else of the output', async () => {
    const outcome = await migrationStatus(
      node(
        "console.log('  2024_01_01_000000_create_users_table ........ [1] Ran');" +
          "console.log('  2024_01_02_000000_create_jobs_table ........ Pending');" +
          "process.stdout.write('  2024_01_03_000000_add_secret ........ Pending')",
      ),
      { cwd: process.cwd(), env },
    );
    expect(outcome).toEqual({ pending: 2 });
  });

  it('gives the exit code of a failed run', async () => {
    expect(
      await migrationStatus(node("console.log('DB_PASSWORD=hunter2 Pending'); process.exit(1)"), {
        cwd: process.cwd(),
        env,
      }),
    ).toEqual({ exitCode: 1 });
  });

  it('kills a run that hangs, with what it started', async () => {
    const started = Date.now();
    const outcome = await migrationStatus(
      node(
        "const { spawn } = require('child_process');" +
          "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });" +
          'console.log(child.pid); setInterval(() => {}, 1000)',
      ),
      { cwd: process.cwd(), env, timeoutMs: 300 },
    );
    expect(outcome).toEqual({ timedOut: true });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('stops a run when its caller cancels, and keeps no outcome', async () => {
    const controller = new AbortController();
    const started = Date.now();
    const outcome = migrationStatus(node('setInterval(() => {}, 1000)'), {
      cwd: process.cwd(),
      env,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 200);
    await expect(outcome).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('starts nothing for a caller that has cancelled already', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'suite-migrations-'));
    try {
      const ran = path.join(dir, 'ran');
      await expect(
        migrationStatus(node(`require('fs').writeFileSync(${JSON.stringify(ran)}, '')`), {
          cwd: process.cwd(),
          env,
          signal: AbortSignal.abort(),
        }),
      ).rejects.toMatchObject({ code: 'CANCELLED' });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(existsSync(ran)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')('leaves no process of a hung run behind', async () => {
    const marker = `suite-migrations-hang-${process.pid}`;
    await migrationStatus(node(`/* ${marker} */ setInterval(() => {}, 1000)`), {
      cwd: process.cwd(),
      env,
      timeoutMs: 300,
    });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const left = execFileSync('ps', ['-axo', 'command'], { encoding: 'utf8' })
      .split('\n')
      .filter((line) => line.includes(marker));
    expect(left).toEqual([]);
  });
});

// WP 13.15b (sites Phase 3 plan §3.1.3): a managed build is the php and node rungs' one action when no usable runtime
// here serves the site and the manifest has a build that does. `values` names it (`kind`, `install`), and the ladder
// only offers what the core picked: the renderer never names a version.
describe('the install actions', () => {
  const noPhp = (): Site => ({
    ...laravelSite(),
    php: { setting: '', runtime: null, problem: 'phpNotFound' },
  });

  it('offers the manifest’s PHP when none is found', async () => {
    const rows = await siteChecks(
      inputs({
        site: noPhp(),
        facts: facts({ phpConstraint: '^8.4' }),
        installable: { php: '8.4.23', node: null },
      }),
      probes(),
    );
    expect(rowOf(rows, 'php')).toMatchObject({
      state: 'problem',
      problem: 'phpNotFound',
      action: 'installPhp',
      values: { constraint: '^8.4', kind: 'php', install: '8.4.23' },
    });
  });

  it('offers it beside a PHP that doesn’t satisfy the constraint', async () => {
    const old: Site = { ...laravelSite(), php: { setting: '', runtime: PHP, problem: 'phpMismatch' } };
    const rows = await siteChecks(
      inputs({
        site: old,
        facts: facts({ phpConstraint: '^8.5' }),
        installable: { php: '8.5.8', node: null },
      }),
      probes(),
    );
    expect(rowOf(rows, 'php')).toMatchObject({
      state: 'warning',
      action: 'installPhp',
      values: { version: '8.4.3', kind: 'php', install: '8.5.8' },
    });
  });

  it('offers no install for a PHP the user picked: an install wouldn’t change their pick', async () => {
    const picked: Site = {
      ...laravelSite(),
      php: { setting: '/opt/php/bin/php', runtime: PHP, problem: 'phpMismatch' },
    };
    const rows = await siteChecks(
      inputs({
        site: picked,
        facts: facts({ phpConstraint: '^8.5' }),
        installable: { php: '8.5.8', node: null },
      }),
      probes(),
    );
    expect(rowOf(rows, 'php')).toMatchObject({ state: 'warning', action: null });
    expect(rowOf(rows, 'php')?.values).not.toHaveProperty('install');
  });

  it('offers nothing when the manifest has no build that serves the site, or one here already does', async () => {
    const none = await siteChecks(inputs({ site: noPhp() }), probes());
    expect(rowOf(none, 'php')).toMatchObject({ problem: 'phpNotFound', action: null });
    expect(rowOf(none, 'php')?.values).not.toHaveProperty('install');
    const fine = await siteChecks(inputs({ installable: { php: '8.4.23', node: '24.22.1' } }), probes());
    expect(rowOf(fine, 'php')).toMatchObject({ state: 'ok', action: null });
    expect(rowOf(fine, 'node')).toMatchObject({ state: 'ok', action: null });
  });

  it('offers the manifest’s Node when none is found, or none satisfies the range', async () => {
    const missing: Site = { ...laravelSite(), node: { runtime: null, problem: 'nodeNotFound' } };
    const rows = await siteChecks(
      inputs({
        site: missing,
        facts: facts({ nodeConstraint: '>=24' }),
        installable: { php: null, node: '24.22.1' },
      }),
      probes(),
    );
    expect(rowOf(rows, 'node')).toMatchObject({
      state: 'problem',
      problem: 'nodeNotFound',
      action: 'installNode',
      values: { kind: 'node', install: '24.22.1' },
    });
    const old = await siteChecks(
      inputs({ facts: facts({ nodeConstraint: '>=24' }), installable: { php: null, node: '24.22.1' } }),
      probes(),
    );
    expect(rowOf(old, 'node')).toMatchObject({
      state: 'warning',
      action: 'installNode',
      values: { version: '22.1.0', constraint: '>=24', kind: 'node', install: '24.22.1' },
    });
  });
});
