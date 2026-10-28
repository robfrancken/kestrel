import type { ProvisionRun } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  asRoot,
  eventually,
  finished,
  logsIn,
  STATE,
  vmCore,
  vmProfile,
  vms,
  type Vm,
  type VmCore,
} from './vm';

// Provisioning on real Ubuntu 24.04 and 26.04 VMs (deploy Phase 3 plan §6 PR 9b; test/vm/README.md), the parts no
// container can play: systemd, sshd and ufw, and each release's own tools. They run only through `pnpm test:vm`, on a
// machine with Multipass, never in `pnpm test` (vitest.config.ts leaves test/vm out unless SUITE_VM_STATE is set) or
// the daily dev run. Each VM goes through its scenarios in order; a later one builds on what the earlier ones left.
//
// - 24.04: the audit of the VM as cloud-init leaves it; a guard that can't be proved (UsePAM off; keys this machine doesn't hold) reverts and changes nothing;
//   the core dying in the ssh guard leaves password login as it was; then a whole provision, a second plan that plans
//   nothing, and a drop-in that sorts first and turns password login back on, which the plan refuses.
// - 26.04: the release's own sudo-rs and uutils against the commands the core runs; a group without its user; a
//   custom AuthorizedKeysFile; then a server set up by hand (a `deploy` user in sudo, nginx and PHP from the archive)
//   adopted, and only what is missing applied.

const MINUTE = 60_000;
/** An admin's own AuthorizedKeysFile, after sshd_config's Include, so the drop-ins come first (#338, B1). */
const CUSTOM_KEYS = 'AuthorizedKeysFile /etc/ssh/authorized_keys/%u .ssh/authorized_keys';
const ubuntuPasswordLogin = (vm: Vm) => logsIn(vm, 'ubuntu', 'password');
const settled = (run: ProvisionRun) => finished(run);
const moduleState = (run: ProvisionRun, id: string) => run.modules.find((m) => m.id === id)?.state;

/** What a hardened, provisioned VM must show, whatever ran it. */
async function expectProvisioned(vm: Vm, profile: ReturnType<typeof vmProfile>): Promise<void> {
  // Password login is off for everyone; root and the deploy user log in by key.
  expect(await ubuntuPasswordLogin(vm)).toBe(false);
  expect(await logsIn(vm, 'root', 'key')).toBe(true);
  expect(await logsIn(vm, profile.deployUser, 'key')).toBe(true);
  const sshd = await asRoot(vm, 'sshd -T -C user=root,host=127.0.0.1,addr=127.0.0.1');
  expect(sshd).toMatch(/^passwordauthentication no$/m);
  expect(sshd).toMatch(/^kbdinteractiveauthentication no$/m);
  // The spelling differs between OpenSSH releases (#320): the guard accepts both.
  expect(sshd).toMatch(/^permitrootlogin (?:prohibit-password|without-password)$/m);
  const ufw = await asRoot(vm, 'ufw status');
  expect(ufw).toMatch(/Status: active/);
  for (const port of ['22/tcp', '80/tcp', '443/tcp']) expect(ufw).toContain(port);
  expect(await asRoot(vm, 'swapon --show=NAME --noheadings')).not.toBe('');
  expect(await asRoot(vm, 'timedatectl show -p Timezone --value')).toContain(profile.timezone);
  expect(await asRoot(vm, 'timedatectl show -p NTP --value')).toContain('yes');
  for (const version of profile.php)
    expect(await asRoot(vm, `systemctl is-active php${version}-fpm`)).toContain('active');
  expect(await asRoot(vm, 'cd / && /usr/local/bin/composer --no-plugins --version')).toMatch(
    /Composer version/,
  );
  // Composer's binary is root's own, which the facts read checks before it runs it (#343).
  expect(await asRoot(vm, "stat -c '%U:%G %a' /usr/local/bin/composer")).toBe('root:root 755\n');
  if (profile.node?.source === 'nodesource') {
    // No apt pin (#343): NodeSource's nodejs must win over the archive's, or the module never reaches done.
    expect(await asRoot(vm, '/usr/bin/node --version')).toMatch(new RegExp(`^v${profile.node.major}\\.`));
    expect(await asRoot(vm, 'apt-cache policy nodejs')).toMatch(/\*\*\*.*\n.*deb\.nodesource\.com/);
  }
  if (profile.database === 'mysql') expect(await asRoot(vm, 'mysql -e "select 1"')).toContain('1');
  // Each service the profile names is enabled and running (#343: `systemctl enable --now` on both releases).
  const services = [
    ...(profile.database === 'none' ? [] : [profile.database]),
    ...(profile.redis ? ['redis-server'] : []),
    'nginx',
    'supervisor',
    ...(profile.fail2ban ? ['fail2ban'] : []),
  ];
  for (const unit of services) {
    expect(await asRoot(vm, `systemctl is-enabled ${unit}`), unit).toContain('enabled');
    expect(await asRoot(vm, `systemctl is-active ${unit}`), unit).toContain('active');
  }
  const apt = await asRoot(vm, 'apt-config dump');
  expect(apt).toContain('APT::Periodic::Unattended-Upgrade "1"');
  expect(apt).toContain('origin=LP-PPA-ondrej-php');
}

/**
 * `/usr/bin/node` as each package ships it (#343 merged): the facts read runs it only as a root-owned file under /usr,
 * following a link. The installed one (NodeSource's) resolves there; the archive's, downloaded only, is a file or a
 * link that stays within /usr.
 */
async function expectNodeBinaries(vm: Vm): Promise<void> {
  expect(
    await asRoot(vm, 'n=$(readlink -f -- /usr/bin/node); printf "%s %s" "$n" "$(stat -c %U -- "$n")"'),
  ).toMatch(/^\/usr\/\S+ root$/);
  const archive = await asRoot(
    vm,
    [
      'set -e',
      'd=$(mktemp -d)',
      'cd "$d"',
      `v=$(apt-cache madison nodejs | awk -F'|' '/(archive|ports)\\.ubuntu\\.com/ { gsub(/ /, "", $2); print $2; exit }')`,
      '[ -n "$v" ]',
      'apt-get download -q "nodejs=$v" >/dev/null 2>&1',
      `dpkg-deb -c ./nodejs_*.deb | awk '$6 == "./usr/bin/node" { print $1, $6, $7, $8 }'`,
      'cd / && rm -rf "$d"',
    ].join('\n'),
  );
  expect(archive).toMatch(/^[-l]\S* \.\/usr\/bin\/node(?: -> (?:nodejs|\/usr\/\S+))?\s*$/);
}

describe.skipIf(STATE === '')('provisioning on the VMs', () => {
  const byRelease = (release: Vm['release']) => vms().find((vm) => vm.release === release)!;

  describe('Ubuntu 24.04', () => {
    const vm = byRelease('24.04');
    let lab: VmCore;
    let serverId = '';
    beforeAll(async () => {
      lab = vmCore();
      serverId = await lab.server(vm);
    });
    afterAll(() => lab?.close());

    it('starts as cloud-init leaves it: password login on, root by key', async () => {
      expect(await ubuntuPasswordLogin(vm)).toBe(true);
      expect(await logsIn(vm, 'root', 'key')).toBe(true);
      const check = await lab.client.deploy.provision.check({ serverId });
      expect(check.preconditions.every((p) => p.status === 'ok')).toBe(true);
      expect(check.loginKeys.some((key) => key.offered)).toBe(true);
      // The audit of a fresh server (deploy Phase 4, DEPLOY-40; audit.vm.test.ts has the provisioned one): passwords
      // and the firewall off are found, each with the module that fixes it.
      const audit = await lab.client.deploy.audit.run({ serverId });
      expect(audit.partial).toBe(false);
      expect(audit.findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'passwordLogin', fix: 'ssh' }),
          expect.objectContaining({ id: 'firewallOff', fix: 'firewall' }),
        ]),
      );
    });

    // #338: a locked useradd account logs in by key only with UsePAM on. Off, the user guard can't be proved.
    it('reverts the user change when UsePAM is off, and changes nothing about logins', async () => {
      await asRoot(
        vm,
        "printf 'UsePAM no\\n' > /etc/ssh/sshd_config.d/00-aaa-usepam.conf && systemctl reload ssh",
      );
      try {
        const run = await lab.until(await lab.provision(serverId, vmProfile()), settled, 30 * MINUTE);
        expect(run).toMatchObject({
          state: 'failed',
          failedModule: 'user',
          error: { data: { reason: 'sshReverted' } },
        });
        expect(await logsIn(vm, 'root', 'key')).toBe(true);
        expect(await asRoot(vm, 'ls /etc/ssh/sshd_config.d')).not.toContain('keys.conf');
      } finally {
        await asRoot(vm, 'rm -f /etc/ssh/sshd_config.d/00-aaa-usepam.conf && systemctl reload ssh');
      }
    });

    it('reverts the user change when this machine holds none of the profile’s keys', async () => {
      const other =
        'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDydSQgjb8jY22IW7xKP6Wn6HAOGUdlbnYXCPkHWWB81 not-held';
      const before = await asRoot(vm, 'sshd -T | sort');
      const run = await lab.until(
        await lab.provision(serverId, vmProfile({ authorizedKeys: [other] })),
        settled,
        30 * MINUTE,
      );
      expect(run).toMatchObject({ state: 'failed', failedModule: 'user' });
      expect(moduleState(run, 'user')).toBe('reverted');
      expect(await asRoot(vm, 'sshd -T | sort')).toBe(before);
      expect(await logsIn(vm, 'root', 'key')).toBe(true);
    });

    it('leaves password login as it was when the core dies in the ssh guard', async () => {
      const dying = vmCore();
      const id = await dying.server(vm);
      const provisionId = await dying.provision(id, vmProfile());
      await dying.until(
        provisionId,
        (run) => run.currentModule === 'ssh' && run.state === 'waitingGuard',
        30 * MINUTE,
      );
      dying.close();
      // The timed revert fires 120 s after it was armed, on the Server, with nobody to cancel it.
      expect(await eventually(() => ubuntuPasswordLogin(vm), 130_000)).toBe(true);
      expect(await logsIn(vm, 'root', 'key')).toBe(true);
    });

    it('provisions the rest, and the VM is hardened, served and kept up to date', async () => {
      const profile = vmProfile();
      const run = await lab.until(await lab.provision(serverId, profile), settled, 40 * MINUTE);
      expect(run).toMatchObject({ state: 'succeeded', error: null });
      // 24.04 runs sshd socket-activated (ssh.socket): password login refused shows `systemctl reload ssh` made the
      // hardening live there too.
      await expectProvisioned(vm, profile);
      await expectNodeBinaries(vm);
    });

    it('plans nothing on a second run', async () => {
      const plan = await lab.client.deploy.provision.plan({ serverId, profile: vmProfile() });
      expect(plan.modules.filter((m) => m.state === 'apply').map((m) => m.id)).toEqual([]);
    });

    // PR 6's table (#343): the ondrej PPA, now added, has a candidate for each version the table says it builds.
    it('finds a build in the PPA of every PHP version the table names for 24.04', async () => {
      for (const version of ['5.6', '7.4', '8.0', '8.3', '8.4', '8.5', '8.6'])
        expect(await asRoot(vm, `apt-cache policy php${version}-fpm`), version).toMatch(
          /Candidate: (?!\(none\))\S+/,
        );
    });

    // #338 (B2): a drop-in that sorts before ours, added after a run, keeps password login on.
    it('refuses to call ssh done when a drop-in that sorts first turns password login back on', async () => {
      await asRoot(
        vm,
        "printf 'PasswordAuthentication yes\\n' > /etc/ssh/sshd_config.d/00-aaa.conf && systemctl reload ssh",
      );
      try {
        await expect(
          lab.client.deploy.provision.plan({ serverId, profile: vmProfile() }),
        ).rejects.toMatchObject({
          data: { reason: 'sshdOverridden' },
        });
      } finally {
        await asRoot(vm, 'rm -f /etc/ssh/sshd_config.d/00-aaa.conf && systemctl reload ssh');
      }
    });
  });

  describe('Ubuntu 26.04', () => {
    const vm = byRelease('26.04');
    let lab: VmCore;
    let serverId = '';
    beforeAll(async () => {
      lab = vmCore();
      serverId = await lab.server(vm);
    });
    afterAll(() => lab?.close());

    // #318: 25.10 and later ship sudo-rs and uutils coreutils. The core's own commands must behave as on 24.04.
    it('runs the core’s commands under sudo-rs and uutils as GNU coreutils and sudo do', async () => {
      expect(await asRoot(vm, 'sudo -n -l -U ubuntu')).toContain('NOPASSWD');
      expect(await asRoot(vm, 'date +%3N')).toMatch(/^\d{3}\n?$/);
      // `install` over a link replaces the link, and never writes through it.
      const over = await asRoot(
        vm,
        [
          'set -e',
          'd=$(mktemp -d)',
          'printf target > "$d/target"; ln -s "$d/target" "$d/link"; printf new > "$d/new"',
          'install -m 0644 -- "$d/new" "$d/link"',
          'printf "%s %s" "$(cat "$d/target")" "$(stat -c %F "$d/link")"',
          'rm -rf "$d"',
        ].join('\n'),
      );
      expect(over).toBe('target regular file');
      const copied = await asRoot(
        vm,
        [
          'set -e',
          'd=$(mktemp -d)',
          'printf target > "$d/target"; ln -s "$d/target" "$d/link"; printf backup > "$d/backup"',
          'cp -p --remove-destination -- "$d/backup" "$d/link"',
          'printf "%s %s" "$(cat "$d/target")" "$(stat -c %F "$d/link")"',
          'rm -rf "$d"',
        ].join('\n'),
      );
      expect(copied).toBe('target regular file');
      expect(await asRoot(vm, 'sshd -T')).toMatch(
        /^permitrootlogin (?:prohibit-password|without-password)$/m,
      );
    });

    // #338: useradd --user-group fails on a group of that name; the plan refuses first.
    it('refuses a deploy user whose group is there without it', async () => {
      await asRoot(vm, 'groupadd deploygroup');
      try {
        await expect(
          lab.client.deploy.provision.plan({ serverId, profile: vmProfile({ deployUser: 'deploygroup' }) }),
        ).rejects.toMatchObject({ data: { reason: 'deployUserReserved' } });
      } finally {
        await asRoot(vm, 'groupdel deploygroup');
      }
    });

    it('adopts a server set up by hand, keeps a custom AuthorizedKeysFile, and applies only what is missing', async () => {
      // By hand: `deploy` in sudo, nginx and the archive's PHP, and ubuntu's key in a key file of the admin's own.
      await asRoot(
        vm,
        [
          'set -e',
          'export DEBIAN_FRONTEND=noninteractive',
          'apt-get update -q && apt-get install -yq nginx php-fpm',
          'useradd --create-home --user-group --shell /bin/bash -G sudo deploy',
          'install -d -m 0755 /etc/ssh/authorized_keys',
          'install -m 0644 /root/.ssh/authorized_keys /etc/ssh/authorized_keys/ubuntu',
          // Only the admin's file lets ubuntu in now.
          'rm -f /home/ubuntu/.ssh/authorized_keys',
          `printf '%s\\n' '${CUSTOM_KEYS}' >> /etc/ssh/sshd_config && systemctl reload ssh`,
        ].join('\n'),
      );
      const php = (await asRoot(vm, 'php -r \'echo PHP_MAJOR_VERSION, ".", PHP_MINOR_VERSION;\'')).trim();
      // The ondrej PPA builds nothing for 26.04: PHP is the archive's, which the plan finds installed (Q8).
      // MariaDB and Redis: `systemctl enable --now` for each service on 26.04 (#343).
      const profile = vmProfile({ php: [php], cliDefault: php, database: 'mariadb', redis: true });
      const plan = await lab.client.deploy.provision.plan({ serverId, profile });
      expect(plan.warnings).toContain('deployUserSudo');
      const states = Object.fromEntries(plan.modules.map((m) => [m.id, m.state]));
      expect(states).toMatchObject({ nginx: 'done', php: 'done' });
      const { provisionId } = await lab.client.deploy.provision.apply({
        planId: plan.planId,
        hash: plan.hash,
      });
      const run = await lab.until(provisionId, settled, 40 * MINUTE);
      // NodeSource's key on 26.04 (PR 6's note): apt may refuse its SHA-1 binding signatures; a failure here says so.
      expect(run).toMatchObject({ state: 'succeeded', error: null });
      await expectProvisioned(vm, profile);
      await expectNodeBinaries(vm);
      // The admin's own key file still lets ubuntu in, ahead of root's file for each user (#338, B1).
      expect(await asRoot(vm, 'sshd -T -C user=ubuntu,host=127.0.0.1,addr=127.0.0.1')).toMatch(
        /^authorizedkeysfile \/etc\/ssh\/authorized_keys\/%u .*-keys\/%u$/m,
      );
      expect(await logsIn(vm, 'ubuntu', 'key')).toBe(true);
      const again = await lab.client.deploy.provision.plan({ serverId, profile });
      expect(again.modules.filter((m) => m.state === 'apply').map((m) => m.id)).toEqual([]);
    });
  });
});
