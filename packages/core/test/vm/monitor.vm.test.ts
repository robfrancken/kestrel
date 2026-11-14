import type { ServerJob } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { REBOOT_ARGV } from '#core/applets/deploy/changes/script';
import { serverChanges } from '#core/servers/changes';
import { readBoot, waitForReboot, type BootRead } from '#core/servers/reboot';
import type { OriginPort } from '#core/services';
import { asRoot, STATE, vmCore, vms, vmSession, type Vm, type VmCore } from './vm';

// A server's upkeep on real Ubuntu 24.04 and 26.04 VMs (monitor applet design §4.9 and §6, MON-32–MON-34; WP 16.18;
// test/vm/README.md), through deploy's engine as the monitor applet reaches it (servers/changes.ts). Run through
// `pnpm test:vm` only. Each VM, in order:
//
// 1. Updates from a local apt repository: the plan pins the version its simulation found and installs exactly that,
//    keeping a hand-edited config file; a newer version published after the plan stops the job (`changedSincePlan`);
//    an update that would remove a package is refused (`updatesWouldRemove`).
// 2. A restart of a running service; never sshd's (`unitNotRestartable`).
// 3. A reboot a minute out: while it is scheduled every other change refuses `serverLocked`; it can be cancelled; once
//    applied again the Server goes down and comes back with the kernel the plan named, and its services running.

const MINUTE = 60_000;
const REPO = '/srv/vm-upkeep';
const LIST = '/etc/apt/sources.list.d/vm-upkeep.list';
const PKG = 'vm-upkeep-dummy';
const OLD = 'vm-upkeep-old';
/** The window the seam's calls come from; their prompts go to the lab's client, which answers them. */
const origin = { windowId: 'w1' } as unknown as OriginPort;

/** Builds `<name>_<version>_all.deb` into the repository (its one config file /etc/<name>.conf), then publishes it. */
const publish = (name: string, version: string, control = '') =>
  [
    'set -e',
    `d=$(mktemp -d); mkdir -p "$d/DEBIAN" "$d/etc"`,
    `printf 'setting=%s\\n' '${version}' > "$d/etc/${name}.conf"`,
    `printf '/etc/%s.conf\\n' '${name}' > "$d/DEBIAN/conffiles"`,
    `printf 'Package: %s\\nVersion: %s\\nArchitecture: all\\nMaintainer: VM test <vm@example.com>\\nDescription: upkeep test\\n%b' ` +
      `'${name}' '${version}' '${control}' > "$d/DEBIAN/control"`,
    `dpkg-deb --build --root-owner-group "$d" ${REPO}/pool/${name}_${version}_all.deb >/dev/null; rm -rf "$d"`,
    `cd ${REPO} && apt-ftparchive packages pool > Packages && ` +
      `apt-ftparchive -o APT::FTPArchive::Release::Origin=vm-upkeep -o APT::FTPArchive::Release::Suite=vm-security ` +
      'release . > Release',
  ].join('\n');

describe.skipIf(STATE === '')('a server’s upkeep on the VMs', () => {
  describe.each(['24.04', '26.04'] as const)('Ubuntu %s', (release) => {
    const vm = (): Vm => vms().find((found) => found.release === release)!;
    let lab: VmCore;
    let serverId = '';

    beforeAll(async () => {
      lab = vmCore();
      serverId = await lab.server(vm());
      // A flat repository the VM trusts, with the dummy at 1.0 installed and 1.1 waiting in a `-security` suite.
      await asRoot(
        vm(),
        [
          'set -e',
          `rm -rf ${REPO} && install -d ${REPO}/pool`,
          `echo 'deb [trusted=yes] file:${REPO} ./' > ${LIST}`,
          publish(PKG, '1.0'),
          publish(OLD, '1.0'),
          'apt-get update -q >/dev/null',
          `DEBIAN_FRONTEND=noninteractive apt-get install -yq ${PKG} ${OLD} >/dev/null`,
          // A hand edit the upgrade must keep.
          `echo 'setting=hand' > /etc/${PKG}.conf`,
          publish(PKG, '1.1'),
          'apt-get update -q >/dev/null',
        ].join('\n'),
      );
    }, 10 * MINUTE);

    afterAll(async () => {
      lab?.close();
      await asRoot(
        vm(),
        [
          `DEBIAN_FRONTEND=noninteractive apt-get purge -yq ${PKG} ${OLD} >/dev/null 2>&1 || true`,
          `rm -rf ${REPO} ${LIST} /etc/${PKG}.conf.dpkg-dist`,
          'apt-get update -q >/dev/null 2>&1 || true',
          'shutdown -c 2>/dev/null || true',
        ].join('\n'),
      );
    });

    const installed = async (name: string) =>
      (await asRoot(vm(), `dpkg-query -W -f '\${Version}' ${name}`)).trim();

    it(
      'installs exactly the version the plan pinned, and keeps the hand-edited config file',
      async () => {
        const { changeSet, detail } = await serverChanges(lab.core.services).plan(
          serverId,
          { area: 'updates', packages: [PKG] },
          origin,
        );
        expect(detail).toMatchObject({
          area: 'updates',
          packages: [{ name: PKG, from: '1.0', to: '1.1', security: true }],
        });
        expect(changeSet).toMatchObject({ riskClass: 'provision', warnings: ['packagesStay'] });
        expect(changeSet.operations).toEqual([
          expect.objectContaining({
            kind: 'command',
            argv: expect.arrayContaining([`${PKG}=1.1`]) as unknown,
          }),
        ]);
        const { job } = await apply(changeSet.changeSetId, changeSet.hash);
        expect(job).toMatchObject({ state: 'succeeded', action: 'install' });
        expect(await installed(PKG)).toBe('1.1');
        expect(await asRoot(vm(), `cat /etc/${PKG}.conf`)).toBe('setting=hand\n');
      },
      10 * MINUTE,
    );

    it(
      'stops before installing when apt would install another version than the plan pinned',
      async () => {
        await asRoot(vm(), publish(PKG, '1.2'));
        await asRoot(vm(), 'apt-get update -q >/dev/null');
        const changeSet = await lab.client.deploy.changes.plan({
          serverId,
          request: { area: 'updates', packages: [PKG] },
        });
        await asRoot(vm(), [publish(PKG, '1.3'), 'apt-get update -q >/dev/null'].join('\n'));
        const { job } = await apply(changeSet.changeSetId, changeSet.hash);
        expect(job).toMatchObject({
          state: 'failed',
          failedStep: 'verify',
          error: { data: { reason: 'changedSincePlan' } },
        });
        expect(await installed(PKG)).toBe('1.1');
      },
      10 * MINUTE,
    );

    it(
      'refuses updates that would remove a package',
      async () => {
        await asRoot(
          vm(),
          [
            publish(PKG, '1.4', `Conflicts: ${OLD}\\nReplaces: ${OLD}\\n`),
            'apt-get update -q >/dev/null',
          ].join('\n'),
        );
        await expect(
          lab.client.deploy.changes.plan({ serverId, request: { area: 'updates', packages: [PKG] } }),
        ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'updatesWouldRemove' } });
        expect(await installed(OLD)).toBe('1.0');
      },
      5 * MINUTE,
    );

    it(
      'restarts a running service, and never sshd',
      async () => {
        const since = async () =>
          (await asRoot(vm(), 'systemctl show -p ActiveEnterTimestampMonotonic --value cron')).trim();
        const before = await since();
        const { job } = await lab.change(serverId, { area: 'restart', units: ['cron.service'] });
        expect(job).toMatchObject({ state: 'succeeded', action: 'restart' });
        expect(await since()).not.toBe(before);
        await expect(
          lab.client.deploy.changes.plan({ serverId, request: { area: 'restart', units: ['ssh.service'] } }),
        ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unitNotRestartable' } });
      },
      5 * MINUTE,
    );

    it(
      'reboots a minute out, holds the server until then, can be cancelled, and comes back as planned',
      async () => {
        const changes = serverChanges(lab.core.services);
        const planReboot = () => changes.plan(serverId, { area: 'reboot' }, origin);
        const first = await planReboot();
        expect(first.changeSet.operations).toEqual([expect.objectContaining({ argv: [...REBOOT_ARGV] })]);
        const { job } = await apply(first.changeSet.changeSetId, first.changeSet.hash);
        expect(job).toMatchObject({ state: 'succeeded', action: 'reboot' });
        expect(await asRoot(vm(), 'grep -x MODE=reboot /run/systemd/shutdown/scheduled')).toBe(
          'MODE=reboot\n',
        );

        // While the reboot is scheduled, the server is locked.
        const locked = await lab.change(serverId, { area: 'restart', units: ['cron.service'] });
        expect(locked.job).toMatchObject({ state: 'failed', error: { data: { reason: 'serverLocked' } } });

        await changes.cancelReboot(serverId, origin);
        expect(await asRoot(vm(), 'test -e /run/systemd/shutdown/scheduled && echo yes || echo no')).toBe(
          'no\n',
        );
        await expect(changes.cancelReboot(serverId, origin)).rejects.toMatchObject({
          data: { reason: 'noRebootScheduled' },
        });

        const second = await planReboot();
        const kernel = second.detail.area === 'reboot' ? second.detail.kernel : null;
        const { job: rebooting } = await apply(second.changeSet.changeSetId, second.changeSet.hash);
        expect(rebooting.state).toBe('succeeded');
        const states: string[] = [];
        const result = await waitForReboot(
          {
            read: async (): Promise<BootRead | null> => {
              try {
                const session = await vmSession(vm(), 'root');
                try {
                  return await readBoot(session, ['cron.service', 'ssh.service']);
                } finally {
                  await session.close();
                }
              } catch {
                return null;
              }
            },
            sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
            now: () => Date.now(),
            onState: (state) => states.push(state),
          },
          { at: Date.now() + MINUTE, kernel, units: ['cron.service', 'ssh.service'] },
        );
        expect(result).toEqual({ state: 'done', kernel, servicesDown: [] });
        expect(states).toEqual(['goingDown', 'returning', 'verifying']);
      },
      20 * MINUTE,
    );

    /** Applies the change set by its hash and waits for its job to end, heard through the seam. */
    async function apply(changeSetId: string, hash: string) {
      const { jobId } = await lab.client.deploy.changes.apply({ changeSetId, hash });
      const job = await new Promise<ServerJob>((resolve) => {
        serverChanges(lab.core.services).onJobEnd(jobId, resolve);
      });
      return { job };
    }
  });
});
