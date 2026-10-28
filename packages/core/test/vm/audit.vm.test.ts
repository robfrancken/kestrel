import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { asRoot, provisioned, STATE, vmCore, vms, type Vm, type VmCore } from './vm';

// The read-only security audit on real Ubuntu 24.04 and 26.04 VMs (deploy Phase 4 plan §6 PR 12, DEPLOY-40;
// test/vm/README.md): the reads no container plays as a Server does (sshd -T, ufw over iptables-nft, nft's own
// tables, sudo -l). Run through `pnpm test:vm` only, after provision.vm.test.ts (or on VMs `provisioned` sets up first).
// Each VM:
//
// - as the deploy user, who has no passwordless sudo: `partial`, the root reads named, ports without process names;
// - as root on the provisioned VM: whole, and neither password login nor the firewall found off;
// - `sshd -T` failing under root (review of #402, item 1): `partial` with `sshd` named, never "Nothing found";
// - Debian's default `inet filter`, with no rule in it (#408): no `foreignFirewall`; one rule in it: found.
//
// The audit changes nothing: each case compares what it can see on the Server before and after.

const MINUTE = 60_000;
/** What an audit could change, if it changed anything: sshd's settings, the firewall, sudo's rules, apt's cache. */
const SNAPSHOT =
  'sshd -T 2>/dev/null | sort | sha256sum; ufw status verbose | sha256sum; nft list ruleset | sha256sum; ' +
  'ls -la --time-style=full-iso /etc/sudoers.d /var/cache/apt | sha256sum';
/** Sorts before every other drop-in, and isn't an sshd keyword: `sshd -T` fails. The running sshd never reads it. */
const BROKEN = '/etc/ssh/sshd_config.d/00-vm-audit-broken.conf';
const ROOT_CHECKS = ['sshd', 'firewall', 'sudoUsers', 'ports'];

describe.skipIf(STATE === '')('the audit on the VMs', () => {
  describe.each(['24.04', '26.04'] as const)('Ubuntu %s', (release) => {
    const vm = (): Vm => vms().find((found) => found.release === release)!;
    let lab: VmCore;
    let asRootId = '';
    let asDeployId = '';
    beforeAll(async () => {
      lab = vmCore();
      asRootId = await lab.server(vm());
      await provisioned(lab, vm(), asRootId);
      asDeployId = await lab.server(vm(), 'deploy');
      // nft, to read and add the foreign table; Ubuntu's ufw runs over iptables-nft without it.
      await asRoot(
        vm(),
        'command -v nft >/dev/null || { export DEBIAN_FRONTEND=noninteractive; apt-get install -yq nftables; }',
      );
    }, 45 * MINUTE);
    afterAll(() => lab?.close());

    /** The audit of `serverId`, and that the Server is as it was before it. */
    async function audit(serverId: string) {
      const before = await asRoot(vm(), SNAPSHOT);
      const result = await lab.client.deploy.audit.run({ serverId });
      expect(await asRoot(vm(), SNAPSHOT)).toBe(before);
      return result;
    }

    it('reads what it can without sudo, names the rest, and lists ports without their processes', async () => {
      expect(await asRoot(vm(), 'sudo -n -l -U deploy || true')).not.toContain('NOPASSWD');
      const result = await audit(asDeployId);
      expect(result).toMatchObject({ partial: true, needsSudo: ROOT_CHECKS });
      expect(result.findings.map((finding) => finding.id)).not.toContain('passwordLogin');
      expect(result.ports.some((port) => port.port === 22)).toBe(true);
      expect(result.ports.every((port) => port.process === null)).toBe(true);
      expect(result.sudoUsers.every((user) => user.unprompted === null)).toBe(true);
    });

    it('reads it all as root on the provisioned VM: password login and the firewall are as provisioning left them', async () => {
      const result = await audit(asRootId);
      expect(result).toMatchObject({ partial: false, needsSudo: [] });
      const ids = result.findings.map((finding) => finding.id);
      expect(ids).not.toContain('passwordLogin');
      expect(ids).not.toContain('firewallOff');
      expect(ids).not.toContain('noUnattendedUpgrades');
      expect(ids).not.toContain('noFail2ban');
      expect(result.ports.find((port) => port.port === 22)?.process).toMatch(/sshd|systemd/);
      // The image's ubuntu user has passwordless sudo (cloud-init's): found, and not the login's own.
      expect(result.sudoUsers).toContainEqual({ name: 'ubuntu', unprompted: true });
      expect(result.findings).toContainEqual(
        expect.objectContaining({ id: 'sudoNoPassword', subject: 'ubuntu' }),
      );
    });

    it('says the audit is partial when sshd -T fails under root, never that nothing was found', async () => {
      await asRoot(vm(), `printf 'NotAnSshdKeyword yes\\n' > ${BROKEN}`);
      try {
        expect(await asRoot(vm(), 'sshd -T >/dev/null 2>&1 && echo read || echo failed')).toBe('failed\n');
        const result = await audit(asRootId);
        expect(result).toMatchObject({ partial: true, needsSudo: ['sshd'] });
        const ids = result.findings.map((finding) => finding.id);
        expect(ids).not.toContain('passwordLogin');
        expect(ids).not.toContain('rootLogin');
      } finally {
        await asRoot(vm(), `rm -f ${BROKEN}`);
      }
      expect(await asRoot(vm(), 'sshd -T >/dev/null 2>&1 && echo read')).toBe('read\n');
    });

    it('finds no foreign firewall in Debian’s empty inet filter table, and finds a rule added to it', async () => {
      await asRoot(
        vm(),
        [
          'set -e',
          'nft add table inet filter',
          "nft add chain inet filter input '{ type filter hook input priority filter; policy accept; }'",
          "nft add chain inet filter forward '{ type filter hook forward priority filter; policy accept; }'",
          "nft add chain inet filter output '{ type filter hook output priority filter; policy accept; }'",
        ].join('\n'),
      );
      try {
        const empty = await audit(asRootId);
        expect(empty.findings.map((finding) => finding.id)).not.toContain('foreignFirewall');
        await asRoot(vm(), 'nft add rule inet filter input tcp dport 9 accept');
        const ruled = await audit(asRootId);
        expect(ruled.findings).toContainEqual(expect.objectContaining({ id: 'foreignFirewall' }));
      } finally {
        await asRoot(vm(), 'nft delete table inet filter');
      }
    });
  });
});
