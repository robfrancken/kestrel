import { brand } from '@suite/brand';
import type { ProvisionStepRequest } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { AreaPlan } from '#core/applets/deploy/changes/area';
import { provision, PROVISION_MODULE_CHECKS } from '#core/applets/deploy/changes/areas/provision';
import {
  PROVISION_PATHS,
  type ModuleInput,
  type ProvisionRead,
} from '#core/applets/deploy/changes/areas/provision/module';
import { keysBody, KEYS_DROP_IN_BODY } from '#core/applets/deploy/changes/areas/provision/user';
import { stampHeader } from '#core/applets/deploy/changes/header';
import type { LiveFile } from '#core/applets/deploy/changes/read';
import { buildJobScript, type SshdGuard } from '#core/applets/deploy/changes/script';
import { jobFiles, jobRunDir } from '#core/applets/deploy/jobs/protocol';
import { asOperations, connectionSession, described, facts, KEY, probe, profile, server } from './fixtures';

// The `user` module (deploy Phase 3 plan §3.4, PR 5): the deploy user, made without a password if it isn't there, given
// /var/www (that folder's own owner only), and its keys in root's /etc/ssh/<exe>-keys/<user>, which sshd reads through
// a drop-in that sorts before cloud-init's. Its change set reloads sshd only behind the sshd guard, proved by new
// sessions as the provisioning login and the deploy user. Review focus 4 and 7.

const exe = brand.executableName;
const KEYS = `/etc/ssh/${exe}-keys/deploy`;
const KEYS_LINE = `authorizedkeysfile .ssh/authorized_keys .ssh/authorized_keys2 /etc/ssh/${exe}-keys/%u`;
const SECOND = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGEDq2YwdpoRK1h056y8Ht/n9Ws4/heeS0NPElT0W3Rw ci';
const request: Extract<ProvisionStepRequest, { step: 'user' }> = {
  area: 'provision',
  step: 'user',
  user: 'deploy',
  keys: [KEY, SECOND],
};

const managed = (entries: [string, string][]): Map<string, LiveFile> =>
  new Map(
    entries.map(([path, body]) => [path, { kind: 'file', text: stampHeader(path, body, null), hash: 'x' }]),
  );

const plan = (read: ProvisionRead = facts(), live: Map<string, LiveFile> = new Map()): AreaPlan =>
  provision.plan({
    request,
    server,
    probe,
    privilege: 'root',
    environment: null,
    appUser: null,
    live,
    inspected: read,
  });

const deployUser = (
  patch: Partial<{
    uid: number;
    admin: boolean;
    nopasswd: boolean;
    primaryGroup: string;
    shell: string;
  }> = {},
) =>
  new Map([
    [
      'root',
      { uid: 0, groups: ['root'], nopasswd: false, admin: false, primaryGroup: 'root', shell: '/bin/bash' },
    ],
    [
      'deploy',
      {
        uid: 1001,
        groups: ['deploy'],
        nopasswd: false,
        admin: false,
        primaryGroup: 'deploy',
        shell: '/bin/bash',
        ...patch,
      },
    ],
  ]);
/** `sshd -T`'s AuthorizedKeysFile for both logins. */
const keysFiles = (value: string) =>
  new Map([
    ['root', new Map([['authorizedkeysfile', value]])],
    ['deploy', new Map([['authorizedkeysfile', value]])],
  ]);
/** What sshd -T gives once the drop-in is in effect: its default files, then root's. */
const OURS = KEYS_LINE.slice('authorizedkeysfile '.length);
/** Root's file of each user's keys alone. */
const ROOTS = `/etc/ssh/${exe}-keys/%u`;

const check = (input: Partial<ModuleInput> = {}) =>
  PROVISION_MODULE_CHECKS.user!.check({ server, probe, profile, facts: facts(), live: new Map(), ...input });

const BUILD = {
  jobId: 'job_user',
  marker: 'ab'.repeat(16),
  files: jobFiles(jobRunDir('/root', 'job_user')),
  lockDir: `/run/lock/${exe}-server`,
  by: 'Ada',
  privilege: 'root' as const,
};

describe('the user step', () => {
  it('makes the deploy user, gives it /var/www, and writes its keys behind the sshd guard', async () => {
    const planned = plan();
    expect(described(planned.operations)).toEqual([
      'useradd --create-home --user-group --shell /bin/bash -- deploy',
      'install -d -o deploy -g deploy -m 0755 -- /var/www',
      `install -d -m 0755 -- /etc/ssh/${exe}-keys`,
      `file ${KEYS}`,
      `file ${PROVISION_PATHS.keysDropIn}`,
      'sshd -t',
      'systemctl reload ssh',
    ]);
    expect(planned.riskClass).toBe('provision');
    expect(planned.guard?.job).toEqual({
      kind: 'sshd',
      seconds: 120,
      logins: ['root', 'deploy'],
      client: '192.168.4.7',
      local: { address: '10.0.0.5', port: 22 },
      expect: [KEYS_LINE],
    });
    // The keys file holds exactly the profile's keys; sshd skips the managed header's `#` line.
    const files = planned.operations.flatMap((op) => (op.kind === 'file' ? [op] : []));
    expect(files[0]).toMatchObject({ path: KEYS, owner: 'root', group: 'root', mode: '0644' });
    expect(files[0]!.body).toBe(`${KEY}\n${SECOND}\n`);
    await expect(files[1]!.body?.replaceAll(exe, '<exe>')).toMatchFileSnapshot(
      'golden/sshd-keys.conf.golden',
    );
    // The engine's own checks and the job's take it, guard and all.
    expect(() =>
      buildJobScript({ ...BUILD, operations: asOperations(planned.operations), guard: planned.guard!.job }),
    ).not.toThrow();
    expect(provision.reads(request, null).paths).toEqual([KEYS, PROVISION_PATHS.keysDropIn]);
  });

  it('keeps an existing deploy user, and changes only /var/www’s own owner when someone else has it', () => {
    const existing = facts({ users: deployUser(), wwwOwner: 'www-data' });
    expect(described(plan(existing).operations).slice(0, 2)).toEqual([
      'install -d -o deploy -g deploy -m 0755 -- /var/www',
      `install -d -m 0755 -- /etc/ssh/${exe}-keys`,
    ]);
    const owned = facts({ users: deployUser(), wwwOwner: 'deploy' });
    expect(described(plan(owned).operations)[0]).toBe(`install -d -m 0755 -- /etc/ssh/${exe}-keys`);
    // No command is recursive: nothing under /var/www is touched.
    expect(plan(existing).operations.some((op) => op.kind === 'command' && op.argv.includes('-R'))).toBe(
      false,
    );
  });

  it('refuses a system account, and a /var/www that is a link (review of #330)', () => {
    expect(() => plan(facts({ users: deployUser({ uid: 998 }) }))).toThrow(
      expect.objectContaining({ data: { reason: 'deployUserSystem' } }),
    );
    expect(() => plan(facts({ wwwLink: true }))).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'notManaged' } }),
    );
  });

  it('plans nothing once all of it is in place, and no reload without a file to read', () => {
    const live = managed([
      [KEYS, keysBody(request.keys)],
      [PROVISION_PATHS.keysDropIn, KEYS_DROP_IN_BODY],
    ]);
    const effective = { sshd: keysFiles(OURS) };
    expect(plan(facts({ users: deployUser(), wwwOwner: 'deploy', ...effective }), live).operations).toEqual(
      [],
    );
    const someone = plan(facts({ users: deployUser(), wwwOwner: 'root', ...effective }), live);
    expect(described(someone.operations)).toEqual(['install -d -o deploy -g deploy -m 0755 -- /var/www']);
    expect(someone.guard).toBeUndefined();
  });

  // Review of #338 (B2): files as rendered that sshd doesn't use would plan a change set that changes nothing, forever.
  it('refuses, naming the login, when its files are in place but sshd doesn’t read the keys from them', () => {
    const live = managed([
      [KEYS, keysBody(request.keys)],
      [PROVISION_PATHS.keysDropIn, KEYS_DROP_IN_BODY],
    ]);
    const shadowed = facts({
      users: deployUser(),
      wwwOwner: 'deploy',
      sshd: keysFiles('.ssh/authorized_keys'),
    });
    expect(() => plan(shadowed, live)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'sshdOverridden' } }),
    );
    expect(() => plan(shadowed, live)).toThrow(/authorizedkeysfile.*root/);
  });

  // Review of #338 (B1): sshd keeps the first value it reads, so the drop-in keeps a custom AuthorizedKeysFile's paths.
  it('keeps the key files sshd reads now, ahead of its own', () => {
    const custom = facts({ sshd: keysFiles('/etc/ssh/authorized_keys/%u') });
    const planned = plan(custom);
    const dropIn = planned.operations.find(
      (op) => op.kind === 'file' && op.path === PROVISION_PATHS.keysDropIn,
    );
    expect(dropIn?.kind === 'file' && dropIn.body).toBe(
      `AuthorizedKeysFile /etc/ssh/authorized_keys/%u ${ROOTS}\n`,
    );
    expect(planned.guard?.job).toMatchObject({
      expect: [`authorizedkeysfile /etc/ssh/authorized_keys/%u ${ROOTS}`],
    });
    // Once its drop-in is read, sshd -T gives both: the same file again, nothing new.
    const after = facts({
      users: deployUser(),
      wwwOwner: 'deploy',
      sshd: keysFiles(`/etc/ssh/authorized_keys/%u ${ROOTS}`),
    });
    const live = managed([
      [KEYS, keysBody(request.keys)],
      [PROVISION_PATHS.keysDropIn, `AuthorizedKeysFile /etc/ssh/authorized_keys/%u ${ROOTS}\n`],
    ]);
    expect(plan(after, live).operations).toEqual([]);
    // Logins that get different key files (a Match block) can't share one drop-in; nor can a path it can't hold.
    const split = facts({
      sshd: new Map([
        ['root', new Map([['authorizedkeysfile', '.ssh/authorized_keys']])],
        ['deploy', new Map([['authorizedkeysfile', '/srv/keys/%u']])],
      ]),
    });
    expect(() => plan(split)).toThrow(expect.objectContaining({ data: { reason: 'sshdOverridden' } }));
    expect(() => plan(facts({ sshd: keysFiles('/etc/keys/%u";PermitRootLogin yes') }))).toThrow(
      expect.objectContaining({ data: { reason: 'sshdOverridden' } }),
    );
  });

  // Review of #338: an account outside 1000–59999, or one that can't log in, isn't a deploy user to adopt.
  it('refuses system accounts and accounts without a login shell', () => {
    for (const patch of [
      { uid: 65534 },
      { uid: 584788 },
      { shell: '/usr/sbin/nologin' },
      { shell: '/bin/false' },
    ])
      expect(() => plan(facts({ users: deployUser(patch) })), JSON.stringify(patch)).toThrow(
        expect.objectContaining({ data: { reason: 'deployUserSystem' } }),
      );
  });

  // Review of #338: useradd --user-group fails on an existing group, and install -g on another primary group.
  it('refuses a name whose group is taken, or an adopted user whose primary group is another', () => {
    expect(() => plan(facts({ existingGroups: new Set(['root', 'deploy']) }))).toThrow(
      expect.objectContaining({ data: { reason: 'deployUserReserved' } }),
    );
    expect(() => plan(facts({ users: deployUser({ primaryGroup: 'staff' }), wwwOwner: 'root' }))).toThrow(
      expect.objectContaining({ data: { reason: 'deployUserReserved' } }),
    );
  });

  it('reads where this machine connects from, IPv6 too, and again over a session after the approval (#320)', async () => {
    const v6 = plan(facts({ connection: '2001:db8::7 51234 2001:db8::5 2222' }));
    expect(v6.guard?.job).toMatchObject({
      client: '2001:db8::7',
      local: { address: '2001:db8::5', port: 2222 },
    });
    expect(() =>
      buildJobScript({ ...BUILD, operations: asOperations(v6.operations), guard: v6.guard!.job }),
    ).not.toThrow();
    // The laptop moved between the plan and the approval: the job checks sshd -T from where it is now.
    await v6.guard!.recheck(connectionSession('198.51.100.9 40000 203.0.113.5 22'));
    expect(v6.guard!.job as SshdGuard).toMatchObject({
      client: '198.51.100.9',
      local: { address: '203.0.113.5', port: 22 },
    });
    await expect(v6.guard!.recheck(connectionSession(null))).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    expect(() => plan(facts({ connection: null }))).toThrow(expect.objectContaining({ code: 'TOOL_FAILED' }));
  });

  it('is part of a provisioning plan only: it needs what the plan read', () => {
    expect(() =>
      provision.plan({
        request,
        server,
        probe,
        privilege: 'root',
        environment: null,
        appUser: null,
        live: new Map(),
      }),
    ).toThrow('provisioning plan');
  });
});

describe('the user module', () => {
  const inPlace = () => ({
    facts: facts({ users: deployUser(), wwwOwner: 'deploy', sshd: keysFiles(OURS) }),
    live: managed([
      [KEYS, keysBody(profile.authorizedKeys)],
      [PROVISION_PATHS.keysDropIn, KEYS_DROP_IN_BODY],
    ]),
  });

  it('is done only when the user, /var/www, both files and sshd’s keys path are in place', () => {
    expect(check(inPlace())).toMatchObject({ done: true, found: 'deploy exists' });
    expect(check({ ...inPlace(), facts: { ...inPlace().facts, wwwOwner: 'root' } })?.done).toBe(false);
    expect(check({ ...inPlace(), facts: { ...inPlace().facts, sshd: new Map() } })?.done).toBe(false);
    // The deploy user's own value counts too (review of #338).
    const deployOnly = new Map([
      ['root', new Map([['authorizedkeysfile', OURS]])],
      ['deploy', new Map([['authorizedkeysfile', '.ssh/authorized_keys']])],
    ]);
    expect(check({ ...inPlace(), facts: { ...inPlace().facts, sshd: deployOnly } })?.done).toBe(false);
    expect(check({ ...inPlace(), live: new Map() })?.done).toBe(false);
    expect(check({ ...inPlace(), profile: { ...profile, authorizedKeys: [SECOND] } })?.done).toBe(false);
    expect(check()).toMatchObject({
      done: false,
      found: 'No user deploy',
      requests: [{ area: 'provision', step: 'user', user: 'deploy', keys: profile.authorizedKeys }],
    });
    expect(PROVISION_MODULE_CHECKS.user!.paths!(profile)).toEqual([KEYS, PROVISION_PATHS.keysDropIn]);
  });

  it('adopts a deploy user that has sudo, and says so (review focus 7)', () => {
    expect(check({ facts: facts({ users: deployUser({ admin: true }) }) })?.found).toBe(
      'deploy exists and has sudo',
    );
    expect(check({ facts: facts({ users: deployUser({ nopasswd: true }) }) })?.found).toBe(
      'deploy exists and has sudo',
    );
  });

  it('says honestly when sshd limits who logs in (#320)', () => {
    const limited = facts({
      users: deployUser(),
      sshd: new Map([['root', new Map([['allowusers', 'root ops']])]]),
    });
    expect(check({ facts: limited })?.found).toBe(
      'deploy exists; sshd lets only some users in (AllowUsers), so new sessions prove deploy gets in',
    );
  });
});
