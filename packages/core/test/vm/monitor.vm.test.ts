import type { MonitorUpdates } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { asRoot, eventually, STATE, vmCore, vms, type Vm, type VmCore } from './vm';

// {applet.monitor}'s updates and kernel reads on real Ubuntu 24.04 and 26.04 VMs (monitor applet design §6, WP 16.8;
// test/vm/README.md): apt, the kernel and reboot-required as only a real server has them, on 26.04 with its sudo-rs
// and uutils too. Run through `pnpm test:vm` only. Each VM is watched as root through a real core, and each case
// compares what {applet.monitor} reports with what the VM's own tools say:
//
// - a pending security update from a local `<codename>-security` suite, every pending update apt would install, and
//   the reads changing nothing (dpkg's status, apt's lists and caches are as they were);
// - the running kernel and the newest installed, as `uname -r` and `linux-version` say;
// - reboot-required with the packages that asked, the kernel alert it opens, and both gone two checks after it is;
// - unattended upgrades, installed and switched on as dpkg and apt-config say.
//
// The remote reads are WP 16.3's: until they are in the build, a check fails UNSUPPORTED and each case skips itself.

const MINUTE = 60_000;
const PACKAGE = 'suite-vm-dummy';
const REPO = '/srv/apt-vm-test';
const LIST = '/etc/apt/sources.list.d/suite-vm-test.list';
/** What an updates read could change, if it changed anything: dpkg's status, apt's lists and its caches. */
const SNAPSHOT =
  'sha256sum /var/lib/dpkg/status; ls -la --time-style=full-iso /var/lib/apt/lists /var/cache/apt | sha256sum';

/** Builds PACKAGE 1.0 (installed) and 1.1 (in a local suite named after the release's security suite). */
const LOCAL_SECURITY_UPDATE = [
  'set -e',
  'export DEBIAN_FRONTEND=noninteractive',
  'command -v apt-ftparchive >/dev/null || apt-get install -yq apt-utils',
  'suite="$(. /etc/os-release && echo "$VERSION_CODENAME")-security"',
  'work=$(mktemp -d)',
  'for v in 1.0 1.1; do',
  '  mkdir -p "$work/$v/DEBIAN"',
  `  printf 'Package: ${PACKAGE}\\nVersion: %s\\nArchitecture: all\\nMaintainer: VM test <vm@example.invalid>\\nDescription: a package for the monitor VM test\\n' "$v" > "$work/$v/DEBIAN/control"`,
  `  dpkg-deb --build --root-owner-group "$work/$v" "$work/${PACKAGE}_\${v}_all.deb" >/dev/null`,
  'done',
  `dpkg -i "$work/${PACKAGE}_1.0_all.deb" >/dev/null`,
  `mkdir -p ${REPO} && cp "$work/${PACKAGE}_1.1_all.deb" ${REPO}/`,
  `cd ${REPO} && apt-ftparchive packages . > Packages`,
  `apt-ftparchive -o APT::FTPArchive::Release::Suite="$suite" -o APT::FTPArchive::Release::Codename="$suite" -o APT::FTPArchive::Release::Origin=VMTest release . > Release`,
  `echo "deb [trusted=yes] file:${REPO} ./" > ${LIST}`,
  'apt-get update -qq',
  'rm -rf "$work"',
].join('\n');
const REMOVE_LOCAL_UPDATE = [
  'export DEBIAN_FRONTEND=noninteractive',
  `dpkg --purge ${PACKAGE} >/dev/null 2>&1 || true`,
  `rm -rf ${REPO} ${LIST}`,
  'apt-get update -qq || true',
].join('\n');

describe.skipIf(STATE === '')('monitor reads on the VMs', () => {
  describe.each(['24.04', '26.04'] as const)('Ubuntu %s', (release) => {
    const vm = (): Vm => vms().find((found) => found.release === release)!;
    let lab: VmCore;
    let serverId = '';
    /** The remote reads aren't in this build (WP 16.3): every case skips. */
    let pending = false;

    beforeAll(async () => {
      lab = vmCore();
      serverId = await lab.server(vm());
      await lab.client.monitor.servers.watch({ serverId });
      // The first check: done when the Server says when it was checked, or why it couldn't be.
      await eventually(async () => {
        const server = await lab.client.monitor.servers.get({ serverId });
        return server.lastCheckedAt !== null || server.lastError !== null;
      }, 3 * MINUTE);
      pending = (await lab.client.monitor.servers.get({ serverId })).lastError === 'UNSUPPORTED';
    }, 5 * MINUTE);
    afterAll(async () => {
      if (serverId !== '') await lab.client.monitor.servers.unwatch({ serverId, deleteData: true });
      lab?.close();
    });

    /** The updates as a new check reads them: Check now for updates, then the read that is newer than the last. */
    async function updatesNow(): Promise<MonitorUpdates> {
      const before = await lab.client.monitor.updates.get({ serverId }).catch(() => null);
      await lab.client.monitor.servers.check({ serverId, checks: ['updates'] });
      let read: MonitorUpdates | null = null;
      const done = await eventually(async () => {
        read = await lab.client.monitor.updates.get({ serverId }).catch(() => null);
        return read !== null && read.checkedAt !== before?.checkedAt;
      }, 3 * MINUTE);
      expect(done).toBe(true);
      return read!;
    }

    it(
      'reads every pending update apt would install, a security one from its suite, and changes nothing',
      async ({ skip }) => {
        if (pending) skip();
        await asRoot(vm(), LOCAL_SECURITY_UPDATE);
        try {
          const before = await asRoot(vm(), SNAPSHOT);
          const updates = await updatesNow();
          expect(await asRoot(vm(), SNAPSHOT)).toBe(before);

          expect(updates.family).toBe('apt');
          const dummy = updates.pending.find((update) => update.name === PACKAGE);
          expect(dummy).toMatchObject({ from: '1.0', to: '1.1', security: true });
          expect(dummy?.origin).toContain('-security');
          expect(updates.copyCommand).toContain('apt-get install --only-upgrade');
          expect(updates.copyCommand).toContain(PACKAGE);
          // Every upgrade the same simulation finds on the VM (an `Inst` line with the version installed).
          const upgrades = await asRoot(
            vm(),
            "apt-get -s -o Debug::NoLocking=1 dist-upgrade 2>/dev/null | grep '^Inst [^ ]* \\[' | cut -d' ' -f2 || true",
          );
          const names = upgrades.split('\n').filter((name) => name !== '');
          expect(updates.pending.map((update) => update.name)).toEqual(expect.arrayContaining(names));
        } finally {
          await asRoot(vm(), REMOVE_LOCAL_UPDATE);
        }
      },
      10 * MINUTE,
    );

    it(
      'reads the running kernel and the newest installed as the VM has them',
      async ({ skip }) => {
        if (pending) skip();
        const running = (await asRoot(vm(), 'uname -r')).trim();
        const newest = (await asRoot(vm(), 'linux-version list | linux-version sort | tail -n 1')).trim();
        const { kernel } = await updatesNow();
        expect(kernel.running).toBe(running);
        expect(kernel.newestInstalled).toBe(newest);
      },
      5 * MINUTE,
    );

    it(
      'says a reboot is needed while reboot-required is there, alerts once, and clears two checks after',
      async ({ skip }) => {
        if (pending) skip();
        await asRoot(
          vm(),
          "printf '*** System restart required ***\\n' > /var/run/reboot-required; printf 'linux-base\\n' > /var/run/reboot-required.pkgs",
        );
        try {
          const required = await updatesNow();
          expect(required.kernel).toMatchObject({ rebootRequired: true, rebootPackages: ['linux-base'] });
          const { alerts } = await lab.client.monitor.alerts.list({ serverId, state: 'firing' });
          expect(alerts).toContainEqual(expect.objectContaining({ ruleId: 'kernel', severity: 'medium' }));
        } finally {
          await asRoot(vm(), 'rm -f /var/run/reboot-required /var/run/reboot-required.pkgs');
        }
        const cleared = await updatesNow();
        // A newer kernel installed than the one running keeps a reboot needed (needrestart says so too) and the alert
        // open on its own; otherwise both clear.
        if (cleared.kernel.newestInstalled === cleared.kernel.running) {
          expect(cleared.kernel.rebootRequired).toBe(false);
          await updatesNow();
          const { alerts } = await lab.client.monitor.alerts.list({ serverId, state: 'firing' });
          expect(alerts.filter((alert) => alert.ruleId === 'kernel')).toEqual([]);
        }
      },
      10 * MINUTE,
    );

    it(
      'reads unattended upgrades as dpkg and apt-config say',
      async ({ skip }) => {
        if (pending) skip();
        const installed = (
          await asRoot(vm(), "dpkg-query -W -f '${Status}' unattended-upgrades 2>/dev/null || true")
        ).trim();
        const enabled = await asRoot(vm(), 'apt-config dump APT::Periodic::Unattended-Upgrade');
        const { unattended } = await updatesNow();
        expect(unattended.installed).toBe(installed === 'install ok installed');
        // Switched on: installed, and APT::Periodic::Unattended-Upgrade set to anything but "0".
        expect(unattended.enabled).toBe(
          unattended.installed && /^APT::Periodic::Unattended-Upgrade "(?!0")[^"]+";$/m.test(enabled),
        );
      },
      5 * MINUTE,
    );
  });
});
