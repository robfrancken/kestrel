import type { ServerJob } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { REBOOT_ARGV } from '#core/applets/deploy/changes/script';
import { serverChanges } from '#core/servers/changes';
import type { OriginPort } from '#core/services';
import { asRoot, eventually, STATE, vmCore, vms, type Vm, type VmCore } from './vm';

// A server's upkeep on real Ubuntu 24.04 and 26.04 VMs (monitor applet design §4.9 and §6, MON-32–MON-34; WPs 16.18
// and 16.19; test/vm/README.md), through deploy's engine as the monitor applet reaches it (servers/changes.ts), then
// through the monitor's own methods. Run through `pnpm test:vm` only. Each VM, in order:
//
// 1. Updates from a local apt repository: the plan pins the version its simulation found and installs exactly that,
//    keeping a hand-edited config file; a newer version published after the plan stops the job (`changedSincePlan`);
//    an update that would remove a package is refused (`updatesWouldRemove`).
// 2. A restart of a running service; never sshd's (`unitNotRestartable`).
// 3. Through the monitor: a pending update planned and installed, then gone from its pending list.
// 4. Through the monitor: a reboot a minute out. While it is scheduled the server is locked (`serverLocked`); it can be
//    cancelled; applied again, monitor.reboot.changed follows it down and back to `done`, with the kernel the plan
//    named and its services running, and no rebootFailed alert.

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

    // WP 16.19: the monitor applet's side, through its own methods.
    it(
      'through the monitor: plans the pending update, installs it, and reads the updates again so it is gone',
      async () => {
        await lab.client.monitor.servers.watch({ serverId });
        await asRoot(vm(), [publish(PKG, '1.5'), 'apt-get update -q >/dev/null'].join('\n'));
        const pending = async () =>
          (await lab.client.monitor.updates.get({ serverId })).pending.some((update) => update.name === PKG);
        await lab.client.monitor.servers.check({ serverId, checks: ['updates'] });
        expect(await eventually(pending, MINUTE)).toBe(true);
        const plan = await lab.client.monitor.updates.plan({ serverId, packages: [PKG] });
        expect(plan.detail).toMatchObject({ area: 'updates', packages: [{ name: PKG, to: '1.5' }] });
        const { jobId } = await lab.client.monitor.updates.apply({ planId: plan.planId, hash: plan.hash });
        expect(await ended(jobId)).toMatchObject({ state: 'succeeded', action: 'install' });
        expect(await installed(PKG)).toBe('1.5');
        expect(await eventually(async () => !(await pending()), 2 * MINUTE)).toBe(true);
      },
      10 * MINUTE,
    );

    it(
      'through the monitor: a reboot a minute out holds the server, can be cancelled, and comes back as planned',
      async () => {
        const states: string[] = [];
        const off = lab.client.on('monitor.reboot.changed', ({ reboot }) => {
          if (reboot.serverId === serverId) states.push(reboot.state);
        });
        try {
          const first = await lab.client.monitor.reboot.plan({ serverId });
          expect(first.operations).toEqual([expect.objectContaining({ argv: [...REBOOT_ARGV] })]);
          const { jobId } = await lab.client.monitor.reboot.apply({ planId: first.planId, hash: first.hash });
          expect(await ended(jobId)).toMatchObject({ state: 'succeeded', action: 'reboot' });
          expect(await asRoot(vm(), 'grep -x MODE=reboot /run/systemd/shutdown/scheduled')).toBe(
            'MODE=reboot\n',
          );
          // While it is scheduled, the server is locked: the monitor plans nothing else, and deploy's jobs refuse.
          await expect(lab.client.monitor.updates.plan({ serverId, packages: [PKG] })).rejects.toMatchObject({
            data: { reason: 'serverLocked' },
          });
          const locked = await lab.change(serverId, { area: 'restart', units: ['cron.service'] });
          expect(locked.job).toMatchObject({ state: 'failed', error: { data: { reason: 'serverLocked' } } });

          await lab.client.monitor.reboot.cancel({ serverId });
          expect(await lab.client.monitor.reboot.get({ serverId })).toMatchObject({ state: 'cancelled' });
          expect(await asRoot(vm(), 'test -e /run/systemd/shutdown/scheduled && echo yes || echo no')).toBe(
            'no\n',
          );
          await expect(lab.client.monitor.reboot.cancel({ serverId })).rejects.toMatchObject({
            data: { reason: 'noRebootScheduled' },
          });

          states.length = 0;
          const second = await lab.client.monitor.reboot.plan({ serverId });
          const kernel = second.detail.area === 'reboot' ? second.detail.kernel : null;
          await lab.client.monitor.reboot.apply({ planId: second.planId, hash: second.hash });
          expect(
            await eventually(
              () => Promise.resolve(states.includes('done') || states.includes('checkFailed')),
              16 * MINUTE,
            ),
          ).toBe(true);
          expect(states).toEqual(['scheduled', 'goingDown', 'returning', 'verifying', 'done']);
          expect(await lab.client.monitor.reboot.get({ serverId })).toMatchObject({
            state: 'done',
            kernel,
            servicesDown: [],
          });
          expect((await lab.client.monitor.alerts.list({ serverId })).alerts).not.toContainEqual(
            expect.objectContaining({ ruleId: 'rebootFailed' }),
          );
        } finally {
          off();
        }
      },
      25 * MINUTE,
    );

    /** The job once it has ended, heard through the seam. */
    function ended(jobId: string): Promise<ServerJob> {
      return new Promise((resolve) => {
        serverChanges(lab.core.services).onJobEnd(jobId, resolve);
      });
    }

    /** Applies the change set by its hash and waits for its job to end. */
    async function apply(changeSetId: string, hash: string) {
      const { jobId } = await lab.client.deploy.changes.apply({ changeSetId, hash });
      return { job: await ended(jobId) };
    }
  });
});
