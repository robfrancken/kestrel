import { brand } from '@suite/brand';
import type { ProvisionRootLogin } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { provision, PROVISION_MODULE_CHECKS } from '#core/applets/deploy/changes/areas/provision';
import { PROVISION_PATHS, type ModuleInput } from '#core/applets/deploy/changes/areas/provision/module';
import { hardeningBody } from '#core/applets/deploy/changes/areas/provision/ssh';
import { stampHeader } from '#core/applets/deploy/changes/header';
import type { LiveFile } from '#core/applets/deploy/changes/read';
import { buildJobScript } from '#core/applets/deploy/changes/script';
import { SSHD_DROP_INS } from '#core/applets/deploy/changes/templates';
import { jobFiles, jobRunDir } from '#core/applets/deploy/jobs/protocol';
import { asOperations, described, facts, probe, profile, server } from './fixtures';

// The `ssh` module (deploy Phase 3 plan §3.4, §3.5, PR 5): password and keyboard-interactive login off for everyone,
// and root by key only or not at all, in a drop-in named to sort before cloud-init's 50-cloud-init.conf, since sshd
// keeps the first value it reads (review focus 1). Done only when `sshd -T` already says so. Its change set reloads sshd
// only behind the guard, which checks the effective settings for every kept login before the reload.

const exe = brand.executableName;

const plan = (
  rootLogin: ProvisionRootLogin,
  live: Map<string, LiveFile> = new Map(),
  read: ReturnType<typeof facts> = facts(),
) =>
  provision.plan({
    request: { area: 'provision', step: 'ssh', user: 'deploy', rootLogin },
    server,
    probe,
    privilege: 'root',
    environment: null,
    appUser: null,
    live,
    inspected: read,
  });

const managed = (body: string): Map<string, LiveFile> =>
  new Map([
    [
      PROVISION_PATHS.hardening,
      { kind: 'file', text: stampHeader(PROVISION_PATHS.hardening, body, null), hash: 'x' },
    ],
  ]);

const sshd = (settings: Record<string, string>) =>
  new Map([
    ['root', new Map(Object.entries(settings))],
    ['deploy', new Map(Object.entries(settings))],
  ]);
const HARDENED = {
  passwordauthentication: 'no',
  kbdinteractiveauthentication: 'no',
  permitrootlogin: 'prohibit-password',
};

const check = (input: Partial<ModuleInput> = {}) =>
  PROVISION_MODULE_CHECKS.ssh!.check({ server, probe, profile, facts: facts(), live: new Map(), ...input });

describe('the ssh step', () => {
  it('writes the hardening drop-in, checks it, and reloads sshd behind the guard', async () => {
    const planned = plan('keys');
    expect(described(planned.operations)).toEqual([
      `file ${PROVISION_PATHS.hardening}`,
      'sshd -t',
      'systemctl reload ssh',
    ]);
    const body = planned.operations[0]?.kind === 'file' ? planned.operations[0].body : null;
    await expect(body).toMatchFileSnapshot('golden/sshd-hardening.conf.golden');
    expect(planned.guard?.job).toMatchObject({
      kind: 'sshd',
      seconds: 120,
      logins: ['root', 'deploy'],
      expect: [
        'passwordauthentication no',
        'kbdinteractiveauthentication no',
        'permitrootlogin prohibit-password',
      ],
    });
    expect(plan('no').guard?.job).toMatchObject({
      expect: ['passwordauthentication no', 'kbdinteractiveauthentication no', 'permitrootlogin no'],
    });
    expect(hardeningBody('no')).toContain('PermitRootLogin no\n');
    expect(() =>
      buildJobScript({
        jobId: 'job_ssh',
        marker: 'cd'.repeat(16),
        files: jobFiles(jobRunDir('/root', 'job_ssh')),
        lockDir: `/run/lock/${exe}-server`,
        by: 'Ada',
        privilege: 'root',
        operations: asOperations(planned.operations),
        guard: planned.guard!.job,
      }),
    ).not.toThrow();
  });

  it('sorts its drop-in before cloud-init’s, so its values win (review focus 1)', () => {
    const name = PROVISION_PATHS.hardening.split('/').at(-1)!;
    expect(SSHD_DROP_INS).toContain(name);
    expect([name, '50-cloud-init.conf'].sort()[0]).toBe(name);
  });

  it('plans nothing, and reloads nothing, when the drop-in is already as rendered and in effect', () => {
    expect(plan('keys', managed(hardeningBody('keys')), facts({ sshd: sshd(HARDENED) })).operations).toEqual(
      [],
    );
  });

  // Review of #338 (B2): a file sshd reads first, or a Match block, can keep password login on behind the drop-in.
  it('refuses, naming the setting and the login, when its drop-in is in place but not in effect', () => {
    const matched = facts({
      sshd: new Map([
        ['root', new Map(Object.entries(HARDENED))],
        ['deploy', new Map(Object.entries({ ...HARDENED, passwordauthentication: 'yes' }))],
      ]),
    });
    const refused = () => plan('keys', managed(hardeningBody('keys')), matched);
    expect(refused).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'sshdOverridden' } }),
    );
    expect(refused).toThrow(/passwordauthentication yes.*deploy/);
    // Unread settings can't show the drop-in in effect either.
    expect(() => plan('keys', managed(hardeningBody('keys')))).toThrow(
      expect.objectContaining({ data: { reason: 'sshdOverridden' } }),
    );
  });
});

describe('the ssh module', () => {
  it('is done only when sshd -T already says so for every login, and the drop-in is as rendered', () => {
    const live = managed(hardeningBody('keys'));
    expect(check({ facts: facts({ sshd: sshd(HARDENED) }), live })).toMatchObject({
      done: true,
      found: 'Password login off, root login by key only',
    });
    // Older sshd prints `without-password` for `prohibit-password`.
    expect(
      check({ facts: facts({ sshd: sshd({ ...HARDENED, permitrootlogin: 'without-password' }) }), live })
        ?.done,
    ).toBe(true);
    expect(check({ facts: facts({ sshd: sshd(HARDENED) }) })?.done).toBe(false);
  });

  it('is not done while cloud-init’s drop-in keeps password login on (review focus 1)', () => {
    const live = managed(hardeningBody('keys'));
    const cloud = facts({
      sshd: sshd({ ...HARDENED, passwordauthentication: 'yes', permitrootlogin: 'yes' }),
    });
    expect(check({ facts: cloud, live })).toMatchObject({
      done: false,
      found: 'Password login on, root login yes',
      requests: [{ area: 'provision', step: 'ssh', user: 'deploy', rootLogin: 'keys' }],
    });
    // The deploy user's own settings count too: a Match block can differ per user.
    const matched = facts({
      sshd: new Map([
        ['root', new Map(Object.entries(HARDENED))],
        ['deploy', new Map(Object.entries({ ...HARDENED, passwordauthentication: 'yes' }))],
      ]),
    });
    expect(check({ facts: matched, live })?.done).toBe(false);
  });

  it('turns root login off with rootLogin no', () => {
    const live = managed(hardeningBody('no'));
    const off = facts({ sshd: sshd({ ...HARDENED, permitrootlogin: 'no' }) });
    expect(check({ profile: { ...profile, rootLogin: 'no' }, facts: off, live })).toMatchObject({
      done: true,
      found: 'Password login off, root login off',
    });
    expect(
      check({ profile: { ...profile, rootLogin: 'no' }, facts: facts({ sshd: sshd(HARDENED) }), live })?.done,
    ).toBe(false);
  });

  it('says what it can’t read as unknown', () => {
    expect(check()).toMatchObject({ done: false, found: 'Password login unknown, root login unknown' });
  });
});
