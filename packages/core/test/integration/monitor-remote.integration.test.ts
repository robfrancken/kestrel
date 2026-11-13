import { readFileSync } from 'node:fs';
import path from 'node:path';

import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import { fingerprintSha256, openSshSession, type SshSession } from '@suite/ssh';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { monitorAccess } from '#core/applets/monitor/remote/access';
import { createMonitorRemote } from '#core/applets/monitor/remote/remote';
import type { AccessRead, SourceCursor } from '#core/applets/monitor/remote/types';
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

const appSource = (extra: Partial<Extract<SourceCursor, { origin: 'file' }>> = {}): SourceCursor => ({
  id: 'app',
  origin: 'file',
  kind: 'laravel',
  path: APP_LOG,
  root: false,
  envFile: `${APP}/.env`,
  offset: 0,
  inode: null,
  safe: false,
  ...extra,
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
    const cycle = await remote.cycle({ session: lab, access, sources: [], budgetBytes: 1024 * 1024 });
    expect(cycle.health.load).not.toBeNull();
    expect(cycle.health.memory?.totalKb).toBeGreaterThan(0);
    expect(cycle.health.disks.length).toBeGreaterThan(0);
    expect(cycle.health.cpu).toHaveLength(8);
    expect(cycle.health.clock?.epochSeconds).toBeGreaterThan(1_700_000_000);
    expect(cycle.health.topProcesses.length).toBeGreaterThan(0);
  });

  it('reads nginx and PHP-FPM through the systemctl shim, and Supervisor’s programs as root', async () => {
    const { services } = await remote.cycle({ session: lab, access, sources: [], budgetBytes: 1024 });
    // The shim answers is-active only: list-units runs on the VMs (§6).
    expect(services.listed).toBe(false);
    expect(services.units.find((unit) => unit.unit === 'nginx.service')?.state).toBe('running');
    expect(services.supervisor?.some((program) => program.state === 'running')).toBe(true);
  });

  it('discovers the monitor app and its logs without deploy', async () => {
    const discovery = await remote.discover(lab, []);
    expect(discovery.os).toMatchObject({ id: 'ubuntu', version: '24.04' });
    expect(discovery.apps.find((app) => app.path === APP)).toMatchObject({
      from: 'nginx',
      envReadable: true,
    });
    expect(discovery.files.find((file) => file.path === '/var/log/nginx/monitor.access.log')).toMatchObject({
      kind: 'nginxAccess',
      exists: true,
    });
  });

  it('reads the app’s exception with the test secret masked on the server, then through a rotation', async () => {
    await sh(lab, `: > ${APP_LOG}; /usr/local/bin/suite-monitor-exception`);
    const first = await remote.cycle({
      session: lab,
      access,
      sources: [appSource()],
      budgetBytes: 1024 * 1024,
    });
    const chunk = first.files.find((file) => file.id === 'app');
    expect(chunk?.text).toContain('Undefined variable $order');
    expect(chunk?.text).not.toContain(SECRET);
    expect(chunk?.text).toContain('****');

    // Rotate by renaming: the rest of .1, then the new file from its start.
    await sh(
      lab,
      `/usr/local/bin/suite-monitor-exception; mv ${APP_LOG} ${APP_LOG}.1; /usr/local/bin/suite-monitor-exception`,
    );
    const next = await remote.cycle({
      session: lab,
      access,
      sources: [appSource({ offset: chunk!.offset, inode: chunk!.inode })],
      budgetBytes: 1024 * 1024,
    });
    const chunks = next.files.filter((file) => file.id === 'app');
    expect(chunks.map((c) => c.rotated)).toEqual([true, false]);
    expect(chunks.every((c) => c.text.includes('Undefined variable $order'))).toBe(true);
    await sh(lab, `rm -f ${APP_LOG}.1`);
  });

  it('reads nginx’s access log as root after the safe-read check, with a real request’s 500', async () => {
    const access_ = '/var/log/nginx/monitor.access.log';
    const nginx: SourceCursor = {
      id: 'nginx',
      origin: 'file',
      kind: 'nginxAccess',
      path: access_,
      root: true,
      envFile: null,
      offset: 0,
      inode: null,
      safe: false,
    };
    // The first cycle only checks the source; the next reads it.
    const checked = await remote.cycle({ session: lab, access, sources: [nginx], budgetBytes: 1024 * 1024 });
    expect(checked.safe).toEqual(['nginx']);
    await sh(
      lab,
      `curl -s -o /dev/null -H 'Host: monitor.test' http://127.0.0.1:${process.env['SUITE_MONITOR_APP_PORT'] ?? '8080'}/fail || true`,
    );
    const read = await remote.cycle({
      session: lab,
      access,
      sources: [{ ...nginx, safe: true }],
      budgetBytes: 1024 * 1024,
    });
    expect(read.files.find((file) => file.id === 'nginx')?.text).toMatch(/"GET \/fail HTTP\/1\.[01]" 500 /);
  });

  it('lists the pending security update from the local apt repository', async () => {
    const updates = await remote.updates(lab, 'apt', access);
    expect(updates.failed).toBe(false);
    expect(updates.pending).toContainEqual(
      expect.objectContaining({ name: 'suite-dummy', from: '1.0', to: '1.1', security: true }),
    );
    expect(updates.kernel.running).not.toBe('');
  });

  it('shows the read-only login’s gaps: not in adm, no sudo', async () => {
    const ro = await session('server-lab', 22024, 'suite-ro');
    try {
      const roAccess = await remote.access(ro);
      expect(roAccess).toMatchObject({ privilege: 'none', groups: { adm: false, systemdJournal: false } });
      const gaps = monitorAccess(roAccess, await remote.discover(ro, []));
      expect(gaps.gaps.find((gap) => gap.gap === 'admGroup')?.affects).toContain(
        '/var/log/nginx/monitor.access.log',
      );
      expect(gaps.gaps.map((gap) => gap.gap)).toContain('supervisor');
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
      const updates = await remote.updates(app, 'apt', access);
      expect(updates.family).toBe('apt');
      expect(updates.failed).toBe(false);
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
      expect(access).toMatchObject({ family: 'dnf', dnf5: false });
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
