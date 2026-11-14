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
// repository; the read-only login's access gaps; php-app's Debian apt simulation; server-rocky's dnf reads. Runs in
// the dev run only (`pnpm test:integration`).

const remote = createMonitorRemote();
const GENERATED_DIR = path.dirname(path.dirname(KEY));
const SECRET = 'suite-test-secret-4242';
const APP = '/srv/monitor-app';
const APP_LOG = `${APP}/storage/logs/laravel.log`;

const gate = createEgressGate({ sink: memoryLedgerSink() });
/** A session to a lab server's published port as `user`, accepting only the host keys `pnpm test:env:up` made. */
function session(server: string, port: number, user: string): Promise<SshSession> {
  const keys = ['ssh_host_ed25519_key.pub', 'ssh_host_rsa_key.pub'].map(
    (file) =>
      readFileSync(path.join(GENERATED_DIR, 'hostkeys', server, file), 'utf8')
        .trim()
        .split(/\s+/)[1] ?? '',
  );
  return openSshSession({
    hops: [{ host: '127.0.0.1', port, user, auth: 'key', keyFiles: [KEY], agent: null }],
    keepaliveIntervalMs: 10_000,
    keepaliveCountMax: 3,
    readyTimeoutMs: 20_000,
    verifyHostKey: (_index, key) =>
      Promise.resolve(
        keys.includes(key.keyBase64) && key.fingerprintSha256 === fingerprintSha256(key.keyBase64)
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
    const { health } = await remote.cycle({ session: lab, access, sources: [], budgetBytes: 1024 * 1024 });
    expect(health.load1).not.toBeNull();
    expect(health.memoryBytes).toBeGreaterThan(0);
    expect(health.disks.length).toBeGreaterThan(0);
    expect(health.cpu?.total).toBeGreaterThan(0);
    expect(health.serverTime).toBeGreaterThan(1_700_000_000_000);
    expect(health.topProcesses.length).toBeGreaterThan(0);
  });

  it('reads nginx through the systemctl shim, and Supervisor’s programs as root', async () => {
    const { services } = await remote.cycle({ session: lab, access, sources: [], budgetBytes: 1024 });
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
    });
    const cursor = first.chunks.find((c) => c.sourceId === 'nginx')?.cursor;
    expect(cursor).toBeDefined();
    await sh(lab, "curl -s -o /dev/null -H 'Host: monitor.test' http://127.0.0.1:8080/fail || true");
    const read = await remote.cycle({
      session: lab,
      access,
      sources: [nginxSource(cursor)],
      budgetBytes: 1024 * 1024,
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

  it('shows the read-only login’s gaps: not in adm, no sudo', async () => {
    const ro = await session('server-lab', 22024, 'suite-ro');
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
  it('lists the pending security update from the local dnf repository, and the kernels', async () => {
    const rocky = await session('server-rocky', 22025, SSH_USER);
    try {
      const access = await remote.access(rocky);
      expect(access.family).toBe('dnf');
      const updates = await remote.updates(rocky, 'dnf', access);
      expect(updates.pending).toContainEqual(
        expect.objectContaining({ name: 'suite-dummy', security: true }),
      );
      expect(updates.kernel.running).not.toBe('');
    } finally {
      await rocky.close();
    }
  });
});
