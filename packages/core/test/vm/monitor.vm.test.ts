import type { MonitorHardening, MonitorHardeningFinding, MonitorUpdates } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { asRoot, eventually, provisioned, showsPartOf, STATE, vmCore, vms, type Vm, type VmCore } from './vm';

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
// Phase 2 (WP 16.16; §4.7, §4.8), on the VM as provision.vm.test.ts leaves it (or `provisioned` sets up first), each
// case changing one thing and putting it back:
//
// - hardening: SSH taking passwords, ufw off, and an app's `.env` readable by everyone with APP_DEBUG on, each found,
//   then fixed once put back; none of the `.env`'s values reaches the core;
// - end of life: the archive's nginx follows the Ubuntu release's dates, with endoflife.date's real data.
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

    describe('hardening and end of life, on the provisioned VM', () => {
      /**
       * Sorts before provisioning's own `00-<exe>-…` drop-ins, so `sshd -T` takes its value; the running sshd never
       * reads it.
       */
      const PASSWORDS = '/etc/ssh/sshd_config.d/00-0-vm-monitor-passwords.conf';
      /** A Laravel app nginx names: discovery finds a root ending in /public whose folder holds `artisan`. */
      const APP = '/var/www/vm-monitor';
      const SITE = '/etc/nginx/sites-enabled/vm-monitor';
      const APP_KEY = 'base64:dm0tbW9uaXRvci1rZXktbmV2ZXItbGVhdmVzLXRoZS1zZXJ2ZXI=';
      const DB_PASSWORD = 'vm-monitor-db-password-never-leaves';

      beforeAll(async () => {
        if (!pending) await provisioned(lab, vm(), serverId);
      }, 45 * MINUTE);

      /** Hardening as a new check reads it: Check now for discovery and the updates, which read it after them. */
      async function hardeningNow(): Promise<MonitorHardening> {
        const before = (await lab.client.monitor.hardening.list({ serverId })).checkedAt;
        await lab.client.monitor.servers.check({ serverId, checks: ['discovery', 'updates'] });
        let read: MonitorHardening | null = null;
        const done = await eventually(async () => {
          read = await lab.client.monitor.hardening.list({ serverId });
          return read.checkedAt !== null && read.checkedAt !== before;
        }, 5 * MINUTE);
        expect(done).toBe(true);
        return read!;
      }
      const finding = (hardening: MonitorHardening, id: MonitorHardeningFinding['id']) =>
        hardening.findings.find((found) => found.id === id);

      it(
        'reads every check as root, and finds neither password login nor the firewall off where provisioning left them',
        async ({ skip }) => {
          if (pending) skip();
          const hardening = await hardeningNow();
          expect(hardening.unread).toEqual([]);
          for (const id of ['sshPasswordLogin', 'firewallOff', 'noFail2ban', 'noUnattendedUpgrades'] as const)
            expect(finding(hardening, id)?.status ?? 'none', id).not.toBe('open');
          // cloud-init's ubuntu user has passwordless sudo: listed, as information.
          expect(hardening.findings).toContainEqual(
            expect.objectContaining({ id: 'sudoNoPassword', subject: 'ubuntu', severity: 'info' }),
          );
        },
        10 * MINUTE,
      );

      it(
        'finds SSH taking passwords, with the ssh module as its fix, and calls it fixed once it is off again',
        async ({ skip }) => {
          if (pending) skip();
          await asRoot(vm(), `printf 'PasswordAuthentication yes\\n' > ${PASSWORDS}`);
          try {
            expect(await asRoot(vm(), 'sshd -T | grep -i "^passwordauthentication "')).toBe(
              'passwordauthentication yes\n',
            );
            expect(finding(await hardeningNow(), 'sshPasswordLogin')).toMatchObject({
              severity: 'high',
              fix: 'ssh',
              status: 'open',
            });
          } finally {
            await asRoot(vm(), `rm -f ${PASSWORDS}`);
          }
          expect(finding(await hardeningNow(), 'sshPasswordLogin')).toMatchObject({ status: 'fixed' });
        },
        15 * MINUTE,
      );

      it(
        'finds the firewall off, with the firewall module as its fix, and fixed once ufw is on again',
        async ({ skip }) => {
          if (pending) skip();
          expect(await asRoot(vm(), 'ufw status | head -n 1')).toBe('Status: active\n');
          await asRoot(vm(), 'ufw --force disable >/dev/null');
          try {
            expect(finding(await hardeningNow(), 'firewallOff')).toMatchObject({
              severity: 'high',
              fix: 'firewall',
              status: 'open',
            });
          } finally {
            await asRoot(vm(), 'ufw --force enable >/dev/null');
          }
          expect(finding(await hardeningNow(), 'firewallOff')).toMatchObject({ status: 'fixed' });
        },
        15 * MINUTE,
      );

      it(
        'finds an app’s .env readable by everyone with APP_DEBUG on, from two facts read on the server',
        async ({ skip }) => {
          if (pending) skip();
          await asRoot(
            vm(),
            [
              'set -e',
              `mkdir -p ${APP}/public`,
              `touch ${APP}/artisan`,
              `printf 'APP_NAME=VmMonitor\\nAPP_ENV=production\\nAPP_KEY=${APP_KEY}\\nAPP_DEBUG=true\\nDB_PASSWORD=${DB_PASSWORD}\\n' > ${APP}/.env`,
              `chmod 644 ${APP}/.env`,
              `printf 'server {\\n  listen 80;\\n  server_name vm-monitor.test;\\n  root ${APP}/public;\\n}\\n' > ${SITE}`,
              'nginx -t 2>/dev/null',
            ].join('\n'),
          );
          try {
            const hardening = await hardeningNow();
            expect(finding(hardening, 'appDebugInProduction')).toMatchObject({
              severity: 'high',
              subject: 'vm-monitor',
              fix: null,
              status: 'open',
            });
            expect(finding(hardening, 'envReadable')).toMatchObject({
              severity: 'medium',
              subject: 'vm-monitor',
              status: 'open',
            });
            // DEPLOY-14: the awk on the server prints APP_ENV's word and APP_DEBUG's flag, never a value.
            const seen = JSON.stringify([
              hardening,
              await lab.client.monitor.certificates.list({ serverId }),
              await lab.client.monitor.servers.get({ serverId }),
            ]);
            expect(showsPartOf(seen, APP_KEY)).toBe(false);
            expect(showsPartOf(seen, DB_PASSWORD)).toBe(false);

            await asRoot(
              vm(),
              `sed -i 's/^APP_DEBUG=true$/APP_DEBUG=false/' ${APP}/.env && chmod 640 ${APP}/.env`,
            );
            const fixed = await hardeningNow();
            expect(finding(fixed, 'appDebugInProduction')?.status).toBe('fixed');
            expect(finding(fixed, 'envReadable')?.status).toBe('fixed');
          } finally {
            await asRoot(vm(), `rm -rf ${APP} ${SITE}`);
          }
        },
        20 * MINUTE,
      );

      it(
        'lets the archive’s nginx follow the Ubuntu release’s dates, whatever upstream says of its version',
        async ({ skip }) => {
          if (pending) skip();
          await lab.client.settings.set({ key: 'monitor.endOfLifeData', value: true });
          try {
            await hardeningNow();
            const { items, dataAt } = await lab.client.monitor.eol.list({ serverId });
            expect(dataAt).not.toBeNull();
            const os = items.find((item) => item.product === 'ubuntu');
            expect(os).toMatchObject({ version: release, origin: 'distro', follows: 'os' });
            expect(os?.eolFrom).not.toBeNull();
            const dpkg = (await asRoot(vm(), "dpkg-query -W -f='${Version}' nginx")).trim();
            const nginx = items.find((item) => item.product === 'nginx');
            expect(nginx).toMatchObject({
              origin: 'distro',
              follows: 'os',
              status: os?.status,
              eolFrom: os?.eolFrom,
              eoasFrom: os?.eoasFrom,
              latest: null,
            });
            expect(dpkg.startsWith(`${nginx?.version}-`)).toBe(true);
          } finally {
            await lab.client.settings.set({ key: 'monitor.endOfLifeData', value: false });
          }
        },
        10 * MINUTE,
      );
    });
  });
});
