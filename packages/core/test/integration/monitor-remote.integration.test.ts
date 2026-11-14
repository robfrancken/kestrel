import { readFileSync } from 'node:fs';
import path from 'node:path';

import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import { fingerprintSha256, openSshSession, type SshSession } from '@suite/ssh';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createMonitorRemote } from '#core/applets/monitor/remote/remote';
import type { AccessRead, SourceCursor } from '#core/applets/monitor/seams';
import { KEY, labSession, sh, SSH_USER } from './deploy-lab';

// The monitor applet's remote reads against the test environment (monitor applet design §6, WP 16.3;
// test/env/README.md, "server-lab" and "server-rocky"): health; nginx's and PHP-FPM's states through server-lab's
// systemctl shim and Supervisor as root; the monitor app's nginx logs after a real request and its Laravel log with
// the test secret masked on the Server; a rotation by renaming; the pending security update from the local apt
// repository; the read-only login's access gaps; php-app's Debian apt simulation; server-rocky's dnf reads; and a
// health cycle and a log read through bastion-a. Runs in
// the dev run only (`pnpm test:integration`).

const remote = createMonitorRemote();
const GENERATED_DIR = path.dirname(path.dirname(KEY));
const SECRET = 'suite-test-secret-4242';
const APP = '/srv/monitor-app';
const APP_LOG = `${APP}/storage/logs/laravel.log`;

const gate = createEgressGate({ sink: memoryLedgerSink() });
/** A lab server and where to reach it: its published port from here, or its name and port 22 from a bastion. */
interface Hop {
  server: string;
  host: string;
  port: number;
}
const published = (server: string, port: number): Hop => ({ server, host: '127.0.0.1', port });

const hostKeys = (server: string): string[] =>
  ['ssh_host_ed25519_key.pub', 'ssh_host_rsa_key.pub'].map(
    (file) =>
      readFileSync(path.join(GENERATED_DIR, 'hostkeys', server, file), 'utf8')
        .trim()
        .split(/\s+/)[1] ?? '',
  );

/** A session as `user` over `route`'s hops, each accepting only the host keys `pnpm test:env:up` made for it. */
function session(user: string, route: readonly Hop[]): Promise<SshSession> {
  const server = route.at(-1)?.server ?? '';
  return openSshSession({
    hops: route.map(({ host, port }) => ({ host, port, user, auth: 'key', keyFiles: [KEY], agent: null })),
    keepaliveIntervalMs: 10_000,
    keepaliveCountMax: 3,
    readyTimeoutMs: 20_000,
    verifyHostKey: (index, key) =>
      Promise.resolve(
        hostKeys(route[index]?.server ?? '').includes(key.keyBase64) &&
          key.fingerprintSha256 === fingerprintSha256(key.keyBase64)
          ? 'accept'
          : 'reject',
      ),
    keyboardInteractive: () => Promise.resolve(null),
    getSecret: () => Promise.resolve(null),
    openSocket: (target, signal) =>
      gate.connectTcp(
        { ...target, protocol: 'ssh' },
        { applet: 'monitor', reason: 'monitor integration test', source: { kind: 'server', id: server } },
        signal,
      ),
  });
}

const appSource = (cursor: unknown = null): SourceCursor => ({
  source: { id: 'app', kind: 'laravel', origin: 'file', locator: APP_LOG, root: false },
  cursor,
});
const nginxSource = (cursor: unknown = null): SourceCursor => ({
  source: {
    id: 'nginx',
    kind: 'nginxAccess',
    origin: 'file',
    locator: '/var/log/nginx/monitor.access.log',
    root: true,
  },
  cursor,
});

describe('against server-lab', () => {
  let lab: SshSession;
  let access: AccessRead;
  beforeAll(async () => {
    lab = await labSession('server-lab');
    access = await remote.access(lab);
  });
  afterAll(async () => {
    await lab?.close();
  });

  it('reads the login’s access and the server’s health', async () => {
    expect(access).toMatchObject({ login: SSH_USER, privilege: 'sudo', family: 'apt' });
    const { health } = await remote.cycle({
      session: lab,
      access,
      sources: [],
      budgetBytes: 1024 * 1024,
      pinned: [],
    });
    expect(health.load1).not.toBeNull();
    expect(health.memoryBytes).toBeGreaterThan(0);
    expect(health.disks.length).toBeGreaterThan(0);
    expect(health.cpu?.total).toBeGreaterThan(0);
    expect(health.serverTime).toBeGreaterThan(1_700_000_000_000);
    expect(health.topProcesses.length).toBeGreaterThan(0);
  });

  it('reads nginx through the systemctl shim, and Supervisor’s programs as root', async () => {
    const { services } = await remote.cycle({
      session: lab,
      access,
      sources: [],
      budgetBytes: 1024,
      pinned: [],
    });
    // The shim answers is-active only: list-units runs on the VMs (§6).
    expect(services.find((service) => service.id === 'nginx.service')?.state).toBe('running');
    expect(services.some((service) => service.kind === 'supervisor' && service.state === 'running')).toBe(
      true,
    );
  });

  it('discovers the monitor app and its logs without deploy, nginx’s as root after the check', async () => {
    const discovery = await remote.discover(lab, []);
    const byId = new Map(discovery.sources.map((source) => [source.id, source]));
    expect(byId.get('/var/log/nginx/monitor.access.log')).toMatchObject({
      kind: 'nginxAccess',
      root: true,
      available: true,
    });
    expect(byId.get(APP_LOG)).toMatchObject({ kind: 'laravel', maskedBy: 'env', appRoot: APP });
    expect(discovery.releases.map((release) => release.appPath)).toContain(APP);
  });

  it('reads the app’s exception with the test secret masked on the server, then through a rotation', async () => {
    await sh(lab, `: > ${APP_LOG}; /usr/local/bin/suite-monitor-exception`);
    const first = await remote.cycle({
      session: lab,
      access,
      sources: [appSource()],
      budgetBytes: 1024 * 1024,
      pinned: [],
    });
    const chunk = first.chunks.find((c) => c.sourceId === 'app');
    expect(chunk?.backfill).toBe(true);
    expect(chunk?.text).toContain('Undefined variable $order');
    expect(chunk?.text).not.toContain(SECRET);
    expect(chunk?.text).toContain('****');

    // Rotate by renaming: the rest of .1, then the new file from its start, in one chunk.
    await sh(
      lab,
      `/usr/local/bin/suite-monitor-exception; mv ${APP_LOG} ${APP_LOG}.1; /usr/local/bin/suite-monitor-exception`,
    );
    const next = await remote.cycle({
      session: lab,
      access,
      sources: [appSource(chunk?.cursor)],
      budgetBytes: 1024 * 1024,
      pinned: [],
    });
    const rotated = next.chunks.find((c) => c.sourceId === 'app');
    expect(rotated?.backfill).toBe(false);
    expect(rotated?.text.split('Undefined variable $order').length).toBe(3);
    await sh(lab, `rm -f ${APP_LOG}.1`);
  });

  it('reads nginx’s access log as root, with a real request’s 500', async () => {
    const first = await remote.cycle({
      session: lab,
      access,
      sources: [nginxSource()],
      budgetBytes: 1024 * 1024,
      pinned: [],
    });
    const cursor = first.chunks.find((c) => c.sourceId === 'nginx')?.cursor;
    expect(cursor).toBeDefined();
    await sh(lab, "curl -s -o /dev/null -H 'Host: monitor.test' http://127.0.0.1:8080/fail || true");
    const read = await remote.cycle({
      session: lab,
      access,
      sources: [nginxSource(cursor)],
      budgetBytes: 1024 * 1024,
      pinned: [],
    });
    expect(read.chunks.find((c) => c.sourceId === 'nginx')?.text).toMatch(/"GET \/fail HTTP\/1\.[01]" 500 /);
  });

  it('lists the pending security update from the local apt repository', async () => {
    const updates = await remote.updates(lab, 'apt', access);
    expect(updates.pending).toContainEqual(
      expect.objectContaining({ name: 'suite-dummy', from: '1.0', to: '1.1', security: true }),
    );
    expect(updates.copyCommand).toContain('suite-dummy');
    expect(updates.kernel.running).not.toBe('');
  });

  // Phase 2 (WP 16.10): the inventory, read as the login.
  it('reads the OS’s packages and the monitor app’s lockfiles', async () => {
    const discovery = await remote.discover(lab, []);
    const read = await remote.inventory(lab, { access, apps: discovery.releases });
    expect(read.os).toMatchObject({ scope: 'os', format: 'dpkg', state: 'ok' });
    expect(read.os?.packages).toContainEqual(
      expect.objectContaining({ ecosystem: 'Ubuntu:24.04:LTS', name: 'suite-dummy', version: '1.0' }),
    );
    const app = read.apps.find((found) => found.app === 'monitor-app');
    expect(app?.files.map((file) => [file.file, file.state])).toEqual([
      ['vendor/composer/installed.json', 'ok'],
      ['package-lock.json', 'ok'],
    ]);
    expect(app?.files.flatMap((file) => file.packages)).toEqual([
      expect.objectContaining({
        ecosystem: 'Packagist',
        name: 'laravel/framework',
        version: '8.0.0',
        privateSource: false,
      }),
      expect.objectContaining({ ecosystem: 'npm', name: 'lodash', version: '4.17.15', privateSource: false }),
    ]);
  });

  it('shows the read-only login’s gaps: not in adm, no sudo', async () => {
    const ro = await session('suite-ro', [published('server-lab', 22024)]);
    try {
      const roAccess = await remote.access(ro);
      expect(roAccess).toMatchObject({ privilege: 'none', groups: { adm: false, systemdJournal: false } });
      const gaps = Object.fromEntries(roAccess.gaps.map((gap) => [gap.gap, gap.affects]));
      expect(gaps['admGroup']).toContain('/var/log/nginx/monitor.access.log');
      expect(gaps['supervisor']).toEqual(['supervisor']);
    } finally {
      await ro.close();
    }
  });
});

describe('against php-app (Debian)', () => {
  it('runs the apt simulation', async () => {
    const app = await labSession('php-app');
    try {
      const access = await remote.access(app);
      expect(access.family).toBe('apt');
      expect((await remote.updates(app, 'apt', access)).family).toBe('apt');
    } finally {
      await app.close();
    }
  });
});

describe('against server-rocky (dnf)', () => {
  it('lists the pending security update from the local dnf repository, the kernels and the packages', async () => {
    const rocky = await session(SSH_USER, [published('server-rocky', 22025)]);
    try {
      const access = await remote.access(rocky);
      expect(access.family).toBe('dnf');
      const updates = await remote.updates(rocky, 'dnf', access);
      expect(updates.pending).toContainEqual(
        expect.objectContaining({ name: 'suite-dummy', security: true }),
      );
      expect(updates.kernel.running).not.toBe('');
      const { os } = await remote.inventory(rocky, { access, apps: [] });
      expect(os).toMatchObject({ format: 'rpm', state: 'ok' });
      const bash = os?.packages.find((pkg) => pkg.name === 'bash');
      expect(bash).toMatchObject({ ecosystem: 'Rocky Linux:9', dev: false, privateSource: false });
      // rpm's EVR, its epoch always there.
      expect(bash?.version).toMatch(/^\d+:/);
    } finally {
      await rocky.close();
    }
  });
});

// §6: a watched server reached through bastion-a (a jump host on the public and dmz networks), as a Server record with
// a jump host reaches it: the same reads over a session whose last hop is server-lab, by its name, from the bastion.
describe('against server-lab through bastion-a', () => {
  it('runs a health cycle and reads the app’s log through the jump host', async () => {
    const through = await session(SSH_USER, [
      published('bastion-a', 22022),
      { server: 'server-lab', host: 'server-lab', port: 22 },
    ]);
    try {
      const access = await remote.access(through);
      expect(access).toMatchObject({ login: SSH_USER, privilege: 'sudo', family: 'apt' });
      await sh(through, '/usr/local/bin/suite-monitor-exception');
      const read = await remote.cycle({
        session: through,
        access,
        sources: [appSource()],
        budgetBytes: 1024 * 1024,
        pinned: [],
      });
      expect(read.health.load1).not.toBeNull();
      expect(read.health.memoryBytes).toBeGreaterThan(0);
      const chunk = read.chunks.find((c) => c.sourceId === 'app');
      expect(chunk?.text).toContain('Undefined variable $order');
      expect(chunk?.text).not.toContain(SECRET);
    } finally {
      await through.close();
    }
  });
});
