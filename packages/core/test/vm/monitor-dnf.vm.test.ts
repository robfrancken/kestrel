import type { ServerJob } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { serverChanges } from '#core/servers/changes';
import type { OriginPort } from '#core/services';
import { asRoot, STATE, vmCore, vms, type Vm, type VmCore } from './vm';

// Updates on the RHEL family (server observability, item 6; test/vm/README.md), on a Rocky Linux 9 VM: only when
// `pnpm test:vm:up` launched one (SUITE_VM_ROCKY_IMAGE), through deploy's engine as the monitor applet reaches it
// (servers/changes.ts). Run through `pnpm test:vm` only.
//
// 1. Updates from a local dnf repository whose updateinfo marks 1.1 a security update: the plan pins the NEVRA
//    `check-update --security` offers and installs exactly that, keeping a hand-edited config file (an .rpmnew beside).
// 2. A newer build published after the plan stops the job before it installs (`changedSincePlan`).
// 3. A reboot plans on the RHEL family; an area that isn't a server's upkeep still refuses it (`unsupportedOs`).

const MINUTE = 60_000;
const REPO = '/srv/vm-upkeep';
const REPO_FILE = '/etc/yum.repos.d/vm-upkeep.repo';
const PKG = 'vm-upkeep-dummy';
const origin = { windowId: 'w1' } as unknown as OriginPort;

/** Builds `<name>-<version>-1.noarch.rpm` (its one config file /etc/<name>.conf, noreplace) into the repository. */
const build = (version: string) =>
  [
    'set -e',
    'd=$(mktemp -d)',
    `cat > "$d/${PKG}.spec" <<'SPEC'`,
    `Name: ${PKG}`,
    `Version: ${version}`,
    'Release: 1',
    'Summary: upkeep test',
    'License: MIT',
    'BuildArch: noarch',
    '%description',
    'upkeep test',
    '%install',
    'mkdir -p %{buildroot}/etc',
    `echo setting=${version} > %{buildroot}/etc/${PKG}.conf`,
    '%files',
    `%config(noreplace) /etc/${PKG}.conf`,
    'SPEC',
    `rpmbuild -bb --quiet --define "_topdir $d" "$d/${PKG}.spec"`,
    `cp "$d"/RPMS/noarch/*.rpm ${REPO}/ && rm -rf "$d"`,
  ].join('\n');

/** The repository's metadata again, with an updateinfo that marks `security` a security update. */
const publish = (security: string) =>
  [
    'set -e',
    `cd ${REPO} && createrepo_c --quiet --update .`,
    `cat > /tmp/updateinfo.xml <<XML`,
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<updates><update from="vm@example.com" status="final" type="security" version="1">',
    `<id>VM-${security}</id><title>${PKG} ${security}</title><issued date="2026-11-14 00:00:00"/>`,
    `<pkglist><collection short="vm"><name>vm</name><package name="${PKG}" version="${security}" release="1" epoch="0" arch="noarch">`,
    `<filename>${PKG}-${security}-1.noarch.rpm</filename></package></collection></pkglist></update></updates>`,
    'XML',
    `modifyrepo_c --quiet /tmp/updateinfo.xml ${REPO}/repodata && rm -f /tmp/updateinfo.xml`,
    'dnf -q -y makecache >/dev/null',
  ].join('\n');

describe.skipIf(STATE === '' || !vms().some((vm) => vm.release === 'rocky9'))(
  'updates on Rocky Linux 9',
  () => {
    const vm = (): Vm => vms().find((found) => found.release === 'rocky9')!;
    let lab: VmCore;
    let serverId = '';

    beforeAll(async () => {
      lab = vmCore();
      serverId = await lab.server(vm());
      await asRoot(
        vm(),
        [
          'set -e',
          'dnf -q -y install rpm-build createrepo_c >/dev/null',
          `rm -rf ${REPO} && install -d ${REPO}`,
          `printf '[vm-upkeep]\\nname=vm-upkeep\\nbaseurl=file://${REPO}\\nenabled=1\\ngpgcheck=0\\n' > ${REPO_FILE}`,
          build('1.0'),
          publish('1.0'),
          `dnf -q -y install ${PKG} >/dev/null`,
          // A hand edit the upgrade must keep.
          `echo 'setting=hand' > /etc/${PKG}.conf`,
          build('1.1'),
          publish('1.1'),
        ].join('\n'),
      );
    }, 15 * MINUTE);

    afterAll(async () => {
      lab?.close();
      await asRoot(
        vm(),
        [
          `dnf -q -y remove ${PKG} >/dev/null 2>&1 || true`,
          `rm -rf ${REPO} ${REPO_FILE} /etc/${PKG}.conf.rpmnew /etc/${PKG}.conf.rpmsave`,
          'dnf -q -y makecache >/dev/null 2>&1 || true',
        ].join('\n'),
      );
    });

    const installed = async () => (await asRoot(vm(), `rpm -q --qf '%{VERSION}-%{RELEASE}' ${PKG}`)).trim();

    /** The job once it has ended, heard through the seam. */
    const ended = (jobId: string): Promise<ServerJob> =>
      new Promise((resolve) => serverChanges(lab.core.services).onJobEnd(jobId, resolve));

    it(
      'installs exactly the NEVRA the plan pinned from dnf’s security updates, and keeps the hand-edited config file',
      async () => {
        const { changeSet, detail } = await serverChanges(lab.core.services).plan(
          serverId,
          { area: 'updates', packages: 'security' },
          origin,
        );
        expect(detail).toMatchObject({
          area: 'updates',
          packages: [{ name: PKG, arch: 'noarch', from: '1.0-1', to: '1.1-1', security: true }],
        });
        expect(changeSet).toMatchObject({ riskClass: 'provision', warnings: ['packagesStay'] });
        expect(changeSet.operations).toEqual([
          expect.objectContaining({
            kind: 'command',
            argv: ['dnf', 'upgrade', '-y', '--setopt=install_weak_deps=False', `${PKG}-1.1-1.noarch`],
          }),
        ]);
        const { jobId } = await lab.client.deploy.changes.apply({
          changeSetId: changeSet.changeSetId,
          hash: changeSet.hash,
        });
        expect(await ended(jobId)).toMatchObject({ state: 'succeeded', action: 'install' });
        expect(await installed()).toBe('1.1-1');
        expect(await asRoot(vm(), `cat /etc/${PKG}.conf`)).toBe('setting=hand\n');
      },
      10 * MINUTE,
    );

    it(
      'stops before installing when dnf offers another build than the plan pinned',
      async () => {
        await asRoot(vm(), [build('1.2'), publish('1.2')].join('\n'));
        const changeSet = await lab.client.deploy.changes.plan({
          serverId,
          request: { area: 'updates', packages: [PKG] },
        });
        await asRoot(vm(), [build('1.3'), publish('1.3')].join('\n'));
        const { jobId } = await lab.client.deploy.changes.apply({
          changeSetId: changeSet.changeSetId,
          hash: changeSet.hash,
        });
        expect(await ended(jobId)).toMatchObject({
          state: 'failed',
          failedStep: 'verify',
          error: { data: { reason: 'changedSincePlan' } },
        });
        expect(await installed()).toBe('1.1-1');
      },
      10 * MINUTE,
    );

    it(
      'plans a reboot, and still refuses what isn’t a server’s upkeep',
      async () => {
        const reboot = await lab.client.deploy.changes.plan({ serverId, request: { area: 'reboot' } });
        expect(reboot.operations).toHaveLength(1);
        await expect(
          lab.client.deploy.changes.plan({ serverId, request: { area: 'firewall', action: 'enable' } }),
        ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unsupportedOs' } });
      },
      5 * MINUTE,
    );
  },
);
