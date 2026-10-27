import { spawnSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import {
  factsScript,
  parseFacts,
  PROVISION_FACTS_HEADER,
  type FactsRequest,
} from '#core/applets/deploy/provision/facts';

// What a provisioning plan reads on the Server besides the probe (deploy Phase 3 plan §3.1, §3.4): one read-only
// script that inserts only shellQuote'd values it checked, and frames every line with a random marker. Its output is
// the Server's own: a line with another marker is never read, and every field is checked and cut here.

const MARKER = 'abcdefabcdefabcdefabcdefabcdef12';
const request: FactsRequest = {
  root: 'sudo',
  users: ['ubuntu', 'deploy'],
  sshdLogins: ['ubuntu', 'deploy'],
  timezone: 'Europe/Berlin',
  packages: ['nginx', 'curl', 'unattended-upgrades'],
  units: ['nginx', 'fail2ban'],
};
const say = (marker: string, ...fields: string[]) => `\u001e${marker}\u001f${fields.join('\u001f')}\n`;
const out = (...lines: string[][]) => lines.map((fields) => say(MARKER, ...fields)).join('');

/** A fresh Ubuntu 24.04 cloud image, reached as ubuntu with passwordless sudo. */
const FRESH = out(
  ['systemd', 'yes'],
  ['apt', 'yes'],
  ['swap', '0'],
  ['rootfs', 'ext4'],
  ['tz', 'Etc/UTC'],
  ['ntp', 'yes'],
  ['zone', 'yes'],
  ['conn', '192.168.4.7 51234 10.0.0.5 22'],
  ['pkg', 'curl', 'install ok installed'],
  ['pkg', 'nginx', ''],
  ['pkg', 'unattended-upgrades', 'deinstall ok config-files'],
  ['unit', 'nginx', '', 'inactive'],
  ['unit', 'fail2ban', 'enabled', 'active'],
  ['user', 'ubuntu', '1000', 'ubuntu adm sudo', 'yes', 'yes', 'ubuntu', '/bin/bash'],
  ['group', 'ubuntu'],
  ['www', 'root'],
  ['match', 'no'],
  ['sshd', 'ubuntu', 'passwordauthentication', 'yes'],
  ['sshd', 'ubuntu', 'permitrootlogin', 'without-password'],
  ['sshd', 'ubuntu', 'authorizedkeysfile', '.ssh/authorized_keys .ssh/authorized_keys2'],
  ['composer', ''],
  ['node', 'v24.1.0'],
);

describe('the provisioning facts', () => {
  it('reads a fresh Server', () => {
    const facts = parseFacts(FRESH, MARKER, request);
    expect(facts).toEqual({
      systemd: true,
      apt: true,
      swapKb: 0,
      rootFs: 'ext4',
      timezone: 'Etc/UTC',
      ntp: true,
      zoneKnown: true,
      connection: '192.168.4.7 51234 10.0.0.5 22',
      packages: new Set(['curl']),
      units: new Map([
        ['nginx', { enabled: false, active: false }],
        ['fail2ban', { enabled: true, active: true }],
      ]),
      users: new Map([
        [
          'ubuntu',
          {
            uid: 1000,
            groups: ['ubuntu', 'adm', 'sudo'],
            nopasswd: true,
            admin: true,
            primaryGroup: 'ubuntu',
            shell: '/bin/bash',
          },
        ],
      ]),
      existingGroups: new Set(['ubuntu']),
      wwwOwner: 'root',
      wwwLink: false,
      sshdMatch: false,
      sshd: new Map([
        [
          'ubuntu',
          new Map([
            ['passwordauthentication', 'yes'],
            ['permitrootlogin', 'without-password'],
            ['authorizedkeysfile', '.ssh/authorized_keys .ssh/authorized_keys2'],
          ]),
        ],
      ]),
      composer: null,
      nodeMajor: 24,
    });
  });

  it('reads what is missing as such: no systemd, apt or zone, no www, no tools', () => {
    const facts = parseFacts(
      out(['swap', '2097148'], ['ntp', 'no'], ['composer', 'Composer version 2.8.4 2024-12-11 11:57:47']),
      MARKER,
      request,
    );
    expect(facts).toMatchObject({
      systemd: false,
      apt: false,
      zoneKnown: false,
      swapKb: 2_097_148,
      ntp: false,
      timezone: null,
      rootFs: null,
      connection: null,
      wwwOwner: null,
      composer: '2.8.4',
      nodeMajor: null,
      sshdMatch: false,
    });
    expect(parseFacts(out(['match', 'yes']), MARKER, request).sshdMatch).toBe(true);
  });

  // Review of #330: `sudo` late in a long group list is past the field's cut, so membership is its own field.
  it('reads admin group membership as its own fact, whatever the length of the group list', () => {
    const groups = Array.from({ length: 80 }, (_, i) => `group${i}`).join(' ');
    const facts = parseFacts(out(['user', 'deploy', '1001', groups, '', 'yes']), MARKER, request);
    expect(facts.users.get('deploy')).toMatchObject({ admin: true, nopasswd: false });
    expect(facts.users.get('deploy')!.groups).not.toContain('sudo');
    expect(factsScript(MARKER, request)).toContain("grep -qxE 'sudo|admin|wheel'");
  });

  // Review of #330: sshd's answer is the Server's own text; only printable ASCII reaches `found` or a comparison.
  it('keeps only printable sshd values, and reads who sshd lets in', () => {
    const facts = parseFacts(
      out(
        ['sshd', 'deploy', 'permitrootlogin', 'no\u00e9'],
        ['sshd', 'deploy', 'passwordauthentication', 'no'],
        ['sshd', 'deploy', 'allowusers', 'root ops'],
      ),
      MARKER,
      request,
    );
    expect(facts.sshd.get('deploy')).toEqual(
      new Map([
        ['passwordauthentication', 'no'],
        ['allowusers', 'root ops'],
      ]),
    );
  });

  // Review of #338: what adopting a user needs: its primary group and shell, and whether its own group is taken.
  it('reads each user’s primary group and shell, and which of the names are groups already', () => {
    const facts = parseFacts(
      out(
        ['user', 'deploy', '1001', 'staff', '', '', 'staff', '/usr/sbin/nologin'],
        ['user', 'ubuntu', '1000', 'ubuntu', '', '', 'Bad Group', 'bin/bash'],
        ['group', 'deploy'],
        ['group', 'mallory'],
      ),
      MARKER,
      request,
    );
    expect(facts.users.get('deploy')).toMatchObject({ primaryGroup: 'staff', shell: '/usr/sbin/nologin' });
    expect(facts.users.get('ubuntu')).toMatchObject({ primaryGroup: null, shell: null });
    expect(facts.existingGroups).toEqual(new Set(['deploy']));
    expect(factsScript(MARKER, request)).toContain("grp 'deploy'");
  });

  it('says when /var/www is a link, which no root step follows', () => {
    expect(parseFacts(out(['www', 'root', 'link']), MARKER, request)).toMatchObject({
      wwwLink: true,
      wwwOwner: 'root',
    });
    expect(parseFacts(out(['www', 'root', '']), MARKER, request).wwwLink).toBe(false);
  });

  it('never reads a line with another marker, the first of each kind wins', () => {
    const forged =
      say('0'.repeat(32), 'user', 'deploy', '0', 'root', 'yes') + say('0'.repeat(32), 'systemd', 'yes');
    const facts = parseFacts(forged + out(['www', 'deploy'], ['www', 'root']), MARKER, request);
    expect(facts.users.size).toBe(0);
    expect(facts.systemd).toBe(false);
    expect(facts.wwwOwner).toBe('deploy');
  });

  it('keeps only what it asked for, and checks every field', () => {
    const facts = parseFacts(
      out(
        ['pkg', 'openssh-server', 'install ok installed'],
        ['unit', 'ssh', 'enabled', 'active'],
        ['user', 'mallory', '0', 'root', 'yes'],
        ['user', 'deploy', 'zero', 'deploy', ''],
        ['sshd', 'mallory', 'passwordauthentication', 'yes'],
        ['sshd', 'deploy', 'banner', '/etc/issue'],
        ['sshd', 'deploy', 'permitrootlogin', 'x'.repeat(2000)],
        ['rootfs', 'ext4; rm -rf /'],
        ['tz', '../../etc/shadow'],
        ['conn', '192.168.4.7 51234 10.0.0.5'],
        ['www', 'Root User'],
        ['swap', '-5'],
        ['node', 'v24.x'],
      ),
      MARKER,
      request,
    );
    expect(facts.packages.size).toBe(0);
    expect(facts.units.size).toBe(0);
    expect(facts.users.size).toBe(0);
    expect([...facts.sshd.keys()]).toEqual(['deploy']);
    expect(facts.sshd.get('deploy')).toEqual(new Map([['permitrootlogin', 'x'.repeat(512)]]));
    expect(facts).toMatchObject({
      rootFs: null,
      timezone: null,
      connection: null,
      wwwOwner: null,
      swapKb: 0,
      nodeMajor: null,
    });
  });

  it('is a script bash parses, for each way of reading as root', () => {
    for (const root of ['sudo', 'root', null] as const) {
      const { status, stderr } = spawnSync('bash', ['-n', '-c', factsScript(MARKER, { ...request, root })]);
      expect([root, status, stderr.toString()]).toEqual([root, 0, '']);
    }
  });

  // Review of #330: the tools' versions run from /, without Composer's plugins or scripts, and only Ubuntu's own node.
  it('asks Composer and node for their versions without running anything of a user’s', () => {
    const script = factsScript(MARKER, request);
    expect(script).toContain(
      'cd / && t /usr/local/bin/composer --no-plugins --no-scripts --no-interaction --version',
    );
    expect(script).toContain('cd / && t "$n" --version');
    expect(script).not.toMatch(/\bt node --version/);
    // Review of #343: only a file of root's, not a link, runs, whoever the login is.
    expect(script).toContain(
      '[ ! -L /usr/local/bin/composer ] && [ "$(stat -c %u -- /usr/local/bin/composer)" = 0 ]',
    );
    // #343 merged: /usr/bin/node may be a link (node → nodejs): its target runs when it is root's and under /usr.
    expect(script).toContain('n=$(readlink -f -- /usr/bin/node 2>/dev/null)');
    expect(script).toContain('case "$n" in /usr/*)');
    expect(script).toContain('[ "$(stat -c %u -- "$n")" = 0 ]');
  });

  it('inserts only checked, quoted values, and reads as root only through sudo -n', () => {
    const script = factsScript(MARKER, request);
    expect(script.split('\n')[0]).toBe(PROVISION_FACTS_HEADER);
    expect(script).toContain(`K='${MARKER}'`);
    expect(script).toContain("Z='Europe/Berlin'");
    expect(script).toContain('r() { sudo -n -- "$@"; }');
    for (const line of ["pkg 'nginx'", "unit 'fail2ban'", "user 'deploy'", "login 'ubuntu'"])
      expect(script).toContain(line);
    expect(factsScript(MARKER, { ...request, root: 'root' })).toContain('r() { "$@"; }');
    // Without root nothing is read as root: sshd's settings and sudo's rules stay unread.
    expect(factsScript(MARKER, { ...request, root: null })).toContain('r() { return 1; }');
    expect(factsScript(MARKER, { ...request, timezone: null })).toContain("Z=''");
    for (const bad of [
      { marker: 'not-a-marker' },
      { users: ["deploy'; id; '"] },
      { sshdLogins: ['$(id)'] },
      { timezone: '../../etc/shadow' },
      { packages: ['nginx; id'] },
      { units: ['nginx space'] },
      { users: Array.from({ length: 9 }, (_, i) => `u${i}`) },
    ] as const) {
      const { marker = MARKER, ...rest } = bad as { marker?: string } & Partial<FactsRequest>;
      expect(() => factsScript(marker, { ...request, ...rest }), JSON.stringify(bad)).toThrow();
    }
  });
});
