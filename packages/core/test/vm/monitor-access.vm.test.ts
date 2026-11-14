import { brand } from '@suite/brand';
import type { MonitorAccessSource } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';
import { shellQuote } from '#core/util/shell-quote';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createMonitorRemote } from '#core/applets/monitor/remote/remote';
import { readHardening } from '#core/applets/monitor/remote/hardening';
import {
  asRoot,
  logsIn,
  provisioned,
  PUBLIC_KEY,
  vmCore,
  vmProfile,
  vms,
  vmSession,
  type Vm,
  type VmCore,
} from './vm';

// The monitor login (monitor applet design §4.2 and §4.8, MON-29, D25; WP 16.14) on real Ubuntu 24.04 and 26.04 VMs,
// run only through `pnpm test:vm` (test/vm/README.md). On each provisioned VM: the `monitorAccess` area installs the
// key-only <exe>-monitor login, which then has only adm, systemd-journal and the one sudoers line for its read helper;
// the helper reads what its sources file lists, through the safe-read check, and refuses everything else; the
// monitor applet's own reads (access, discovery, a cycle, hardening) go through it with no other root; the provisioning
// module plans it from the profile and finds it done; and `remove` leaves nothing behind. 26.04 runs sudo-rs.

const exe = brand.executableName;
const USER = `${exe}-monitor`;
const HELPER = `/usr/local/lib/${exe}/monitor-read`;
const SUDOERS = `/etc/sudoers.d/${exe}-monitor`;
const SOURCES = `/etc/${exe}/monitor-sources.conf`;
const AUTH: MonitorAccessSource = { id: '/var/log/auth.log', path: '/var/log/auth.log' };
const LINKED: MonitorAccessSource = { id: 'linked', path: '/var/log/monitor-vm-link.log' };
const MINUTE = 60_000;

/** Runs a script as the monitor login; resolves its exit code and stdout. */
async function asMonitor(vm: Vm, script: string): Promise<{ code: number | null; stdout: string }> {
  const session = await vmSession(vm, USER);
  try {
    const { code, stdout } = await session.exec(`bash -c ${shellQuote(script)}`);
    return { code, stdout };
  } finally {
    await session.close();
  }
}

for (const vm of vms()) {
  describe(`the monitor login on ${vm.name} (Ubuntu ${vm.release})`, () => {
    let lab: VmCore;
    let serverId: string;
    let monitor: SshSession | null = null;
    /** The VM's own profile, as provisioned (26.04: the archive's PHP and MariaDB), with the monitor login on. */
    let profile: ReturnType<typeof vmProfile>;
    beforeAll(async () => {
      lab = vmCore();
      serverId = await lab.server(vm);
      const found = await provisioned(lab, vm, serverId);
      profile = vmProfile({
        php: [found.php],
        cliDefault: found.php,
        database: found.database,
        monitorAccess: true,
      });
    }, 45 * MINUTE);
    afterAll(async () => {
      await monitor?.close();
      await asRoot(vm, 'rm -f /var/log/monitor-vm-link.log').catch(() => undefined);
      lab?.close();
    });

    it(
      'installs as one change set: the login in adm and systemd-journal, and one sudoers line',
      async () => {
        const { changeSet, job } = await lab.change(serverId, {
          area: 'monitorAccess',
          action: 'install',
          keys: [PUBLIC_KEY()],
          sources: [AUTH],
        });
        expect(changeSet.riskClass).toBe('provision');
        expect(job.state).toBe('succeeded');
        const groups = (await asRoot(vm, `id -nG ${USER}`)).trim().split(' ');
        expect(groups).toEqual(expect.arrayContaining(['adm', 'systemd-journal']));
        for (const never of ['sudo', 'admin', 'docker', 'www-data']) expect(groups).not.toContain(never);
        expect(await asRoot(vm, `stat -c '%U:%G %a' ${SUDOERS} ${HELPER} ${SOURCES}`)).toBe(
          'root:root 440\nroot:root 755\nroot:root 644\n',
        );
        expect(await asRoot(vm, 'visudo -c >/dev/null && echo ok')).toBe('ok\n');
        // sudo lists the helper alone for it: no other command, no wildcard.
        const allowed = await asRoot(vm, `sudo -l -U ${USER}`);
        expect(allowed).toContain(HELPER);
        expect(allowed).not.toMatch(/NOPASSWD:\s*ALL|\*/);
        expect(await logsIn(vm, USER, 'key')).toBe(true);
        expect(await logsIn(vm, USER, 'password')).toBe(false);
      },
      10 * MINUTE,
    );

    it(
      'reads as root only through the helper, which refuses anything but its own arguments',
      async () => {
        expect((await asMonitor(vm, 'sudo -n true')).code).not.toBe(0);
        expect((await asMonitor(vm, 'sudo -n cat /etc/shadow')).code).not.toBe(0);
        expect((await asMonitor(vm, `sudo -n -- ${HELPER} sshd`)).stdout).toMatch(/^port \d+$/m);
        for (const args of ['sshd -T', 'bash', 'log /etc/shadow 1 0 10', 'docker-logs --help 0 1'])
          expect((await asMonitor(vm, `sudo -n -- ${HELPER} ${args}`)).code, args).toBe(2);
        const stat = (await asMonitor(vm, `sudo -n -- ${HELPER} stat ${AUTH.id}`)).stdout;
        const [, which, inode, size] = stat.split('\n')[0]!.split('\t');
        expect(which).toBe('0');
        expect(Number(size)).toBeGreaterThan(0);
        const log = await asMonitor(vm, `sudo -n -- ${HELPER} log ${AUTH.id} ${inode} 0 200`);
        expect(log.code).toBe(0);
        expect(log.stdout.length).toBeGreaterThan(0);
        // A log the sources file doesn't list isn't read.
        expect((await asMonitor(vm, `sudo -n -- ${HELPER} log /var/log/syslog 1 0 10`)).code).toBe(3);
      },
      5 * MINUTE,
    );

    it(
      'refuses a listed log that is a hard link elsewhere, whatever the sources file says',
      async () => {
        await asRoot(vm, 'ln -f /etc/shadow /var/log/monitor-vm-link.log');
        const { job } = await lab.change(serverId, {
          area: 'monitorAccess',
          action: 'apply',
          sources: [AUTH, LINKED],
        });
        expect(job.state).toBe('succeeded');
        expect((await asMonitor(vm, `sudo -n -- ${HELPER} stat ${LINKED.id}`)).stdout).toBe(
          `${LINKED.id}\trefused\n`,
        );
        expect((await asMonitor(vm, `sudo -n -- ${HELPER} log ${LINKED.id} 1 0 4096`)).stdout).toBe('');
        await asRoot(vm, 'rm -f /var/log/monitor-vm-link.log');
      },
      5 * MINUTE,
    );

    it(
      'serves the monitor applet’s reads: access, discovery, a cycle and hardening, with no other root',
      async () => {
        monitor = await vmSession(vm, USER);
        const remote = createMonitorRemote();
        const access = await remote.access(monitor);
        expect(access).toMatchObject({
          login: USER,
          privilege: 'none',
          groups: { adm: true, systemdJournal: true },
        });
        expect(access.helper?.sources).toEqual(expect.arrayContaining([AUTH]));
        expect(access.gaps.map((gap) => gap.gap)).not.toContain('admGroup');
        const discovery = await remote.discover(monitor, []);
        const auth = discovery.sources.find((source) => source.id === AUTH.id);
        expect(auth).toMatchObject({ available: true });
        await asRoot(vm, `logger -p auth.info 'monitor-vm-check'`);
        const read = await remote.cycle({
          session: monitor,
          access,
          sources: [
            {
              source: {
                id: AUTH.id,
                kind: 'auth',
                origin: 'file',
                locator: AUTH.path,
                root: auth?.root ?? true,
              },
              cursor: null,
            },
          ],
          budgetBytes: 1024 * 1024,
          pinned: [],
        });
        expect(read.unavailable ?? []).toEqual([]);
        expect(read.chunks.find((chunk) => chunk.sourceId === AUTH.id)?.text).toContain('monitor-vm-check');
        const hardening = await readHardening(monitor, 'helper', [], undefined);
        // sshd -T, the admins' sudo, the foreign rules and the ports' processes, each through the helper.
        expect(hardening.audit.sshd).not.toBeNull();
        expect(hardening.audit.foreignRules).not.toBeNull();
        expect(hardening.audit.sudoUsers.length).toBeGreaterThan(0);
      },
      10 * MINUTE,
    );

    it(
      'is planned by the provisioning module from the profile, and found done once in place',
      async () => {
        const plan = await lab.client.deploy.provision.plan({ serverId, profile });
        expect(plan.modules.find((m) => m.id === 'monitorAccess')?.state).toBe('done');
      },
      10 * MINUTE,
    );

    it(
      'removes the sudoers line, the helper, its sources, the keys and the user, and nothing else',
      async () => {
        await monitor?.close();
        monitor = null;
        const { job } = await lab.change(serverId, { area: 'monitorAccess', action: 'remove' });
        expect(job.state).toBe('succeeded');
        expect(await asRoot(vm, `id -u ${USER} >/dev/null 2>&1 || echo gone`)).toBe('gone\n');
        expect(await asRoot(vm, `ls ${SUDOERS} ${HELPER} ${SOURCES} 2>/dev/null | wc -l`)).toBe('0\n');
        expect(await asRoot(vm, 'visudo -c >/dev/null && echo ok')).toBe('ok\n');
        expect(await logsIn(vm, USER, 'key')).toBe(false);
        const plan = await lab.client.deploy.provision.plan({ serverId, profile });
        expect(plan.modules.find((m) => m.id === 'monitorAccess')?.state).toBe('apply');
      },
      10 * MINUTE,
    );
  });
}
