import { brand } from '@suite/brand';
import { ProvisionProfileSchema, type ProvisionStepRequest, type ServerOperation } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { PlannedOperation } from '#core/applets/deploy/changes/area';
import { AREAS } from '#core/applets/deploy/changes/areas';
import { provision, PROVISION_MODULE_CHECKS } from '#core/applets/deploy/changes/areas/provision';
import {
  PROVISION_PATHS,
  type ModuleInput,
  type ProvisionRead,
} from '#core/applets/deploy/changes/areas/provision/module';
import { stampHeader } from '#core/applets/deploy/changes/header';
import type { LiveFile } from '#core/applets/deploy/changes/read';
import { checkOperations } from '#core/applets/deploy/changes/script';
import { facts, probe, profile, server } from './fixtures';

// The `provision` area's steps built in WP 15.18c (deploy Phase 3 plan §3.4) and their modules' checks: the base
// tools, swap, the clock, nginx, Supervisor, certbot, unattended upgrades, fail2ban and the profile. Each step's
// change set passes the engine's own operation check; each module is `done` only when what it adds is in place.

const exe = brand.executableName;
const golden = (text: string | null | undefined) => (text ?? '').replaceAll(exe, '<exe>');

const plan = (request: ProvisionStepRequest) =>
  provision.plan({
    request,
    server,
    probe,
    privilege: 'root',
    environment: null,
    appUser: null,
    live: new Map(),
  });

/** The planned operations as a new change set shows them, so checkOperations takes them. */
const asOperations = (operations: readonly PlannedOperation[]): ServerOperation[] =>
  operations.map((op): ServerOperation => {
    if (op.kind === 'file')
      return {
        kind: 'file',
        path: op.path,
        owner: op.owner,
        group: op.group,
        mode: op.mode,
        before: null,
        beforeHash: null,
        after: op.body === null ? null : stampHeader(op.path, op.body, null),
        diff: '',
        drift: 'missing',
      };
    if (op.kind === 'command') return { ...op, sudo: false };
    return op;
  });

const argvs = (operations: readonly PlannedOperation[]) =>
  operations.map((op) => (op.kind === 'command' ? op.argv.join(' ') : op.kind));

const check = (id: keyof typeof PROVISION_MODULE_CHECKS, input: Partial<ModuleInput> = {}) =>
  PROVISION_MODULE_CHECKS[id]!.check({
    server,
    probe,
    profile,
    facts: facts(),
    live: new Map(),
    ...input,
  });

const managed = (path: string, body: string): Map<string, LiveFile> =>
  new Map([[path, { kind: 'file', text: stampHeader(path, body, null), hash: 'x' }]]);

const installed = (...names: string[]): Partial<ProvisionRead> => ({
  packages: new Set([...facts().packages, ...names]),
});

describe('the provision area', () => {
  it('is the provision area of the change-set engine', () => {
    expect(AREAS.provision).toBe(provision);
  });

  it('refuses the steps later work packages build, naming them', () => {
    const later: [ProvisionStepRequest, string][] = [
      [{ area: 'provision', step: 'user', user: 'deploy', keys: [profile.authorizedKeys[0]!] }, '15.18d'],
      [{ area: 'provision', step: 'ssh', user: 'deploy', rootLogin: 'keys' }, '15.18d'],
      [{ area: 'provision', step: 'composer' }, '15.18e'],
      [{ area: 'provision', step: 'nodeSource', major: 24 }, '15.18e'],
      [{ area: 'provision', step: 'node', source: 'archive', major: null }, '15.18e'],
    ];
    for (const [request, wp] of later)
      expect(() => provision.reads(request, null), request.step).toThrow(`WP ${wp}`);
  });

  it.each([
    ['base', 'packages curl git unzip acl ca-certificates ufw software-properties-common', null],
    ['nginx', 'packages nginx', 'nginx'],
    ['supervisor', 'packages supervisor', 'supervisor'],
    ['certbot', 'packages certbot', null],
    ['fail2ban', 'packages fail2ban', 'fail2ban'],
  ] as const)('installs %s from the archive as a whole list, and starts its unit', (id, packages, unit) => {
    const planned = plan({ area: 'provision', step: id });
    const [first, ...rest] = planned.operations;
    expect(first?.kind === 'packages' && `packages ${first.install.join(' ')}`).toBe(packages);
    expect(argvs(rest)).toEqual(unit === null ? [] : [`systemctl enable --now ${unit}`]);
    expect(planned).toMatchObject({
      riskClass: 'provision',
      warnings: ['packagesStay'],
      serverReaches: ['archive.ubuntu.com', 'security.ubuntu.com'],
    });
    expect(() => checkOperations(asOperations(planned.operations))).not.toThrow();
  });

  it('adds a swap file of root’s with a unit of its own, never through /etc/fstab', async () => {
    const swap = PROVISION_PATHS.swapFile;
    const planned = plan({ area: 'provision', step: 'swap', mib: 2048 });
    expect(provision.reads({ area: 'provision', step: 'swap', mib: 2048 }, null).paths).toEqual([
      PROVISION_PATHS.swapUnit,
    ]);
    expect(argvs(planned.operations)).toEqual([
      'file',
      `install -d -m 0755 -- /var/lib/${exe}`,
      `install -m 0600 -- /dev/null ${swap}`,
      `fallocate -l 2048MiB -- ${swap}`,
      `mkswap -- ${swap}`,
      'systemctl daemon-reload',
      `systemctl enable --now ${exe}-swap.service`,
    ]);
    const unit = planned.operations[0];
    expect(unit).toMatchObject({
      path: PROVISION_PATHS.swapUnit,
      owner: 'root',
      group: 'root',
      mode: '0644',
    });
    await expect(golden(unit?.kind === 'file' ? unit.body : null)).toMatchFileSnapshot(
      'golden/swap.service.golden',
    );
    expect(() => checkOperations(asOperations(planned.operations))).not.toThrow();
    expect(() => plan({ area: 'provision', step: 'swap', mib: 100 })).toThrow('swapMiB');
  });

  it('sets the time zone and turns NTP on, as one-off commands', () => {
    const planned = plan({ area: 'provision', step: 'time', timezone: 'Europe/Berlin' });
    expect(argvs(planned.operations)).toEqual([
      'timedatectl set-timezone Europe/Berlin',
      'timedatectl set-ntp true',
    ]);
    expect(planned.serverReaches).toEqual(['ntp.ubuntu.com']);
    expect(() => checkOperations(asOperations(planned.operations))).not.toThrow();
    expect(() => plan({ area: 'provision', step: 'time', timezone: '../../etc/shadow' })).toThrow('timezone');
  });

  it('writes apt’s file for unattended upgrades, with only the origins the profile uses', async () => {
    const both = plan({
      area: 'provision',
      step: 'unattendedUpgrades',
      origins: ['ondrejPhp', 'nodesource'],
    });
    expect(argvs(both.operations)).toEqual(['packages', 'file']);
    const file = both.operations[1];
    expect(file?.kind === 'file' && file.path).toBe(PROVISION_PATHS.autoUpgrades);
    await expect(golden(file?.kind === 'file' ? file.body : null)).toMatchFileSnapshot(
      'golden/auto-upgrades.golden',
    );
    const php = plan({ area: 'provision', step: 'unattendedUpgrades', origins: ['ondrejPhp'] }).operations[1];
    expect(php?.kind === 'file' && php.body).not.toContain('nodesource');
    expect(() => checkOperations(asOperations(both.operations))).not.toThrow();
    // apt's files take `//` comments: the managed header is one.
    expect(stampHeader(PROVISION_PATHS.autoUpgrades, 'x\n', null).startsWith(`// ${exe}-managed`)).toBe(true);
  });

  it('records the profile last, as JSON under the managed header, at the write rung', () => {
    const planned = plan({ area: 'provision', step: 'profile', profile });
    expect(planned.riskClass).toBe('write');
    expect(argvs(planned.operations)).toEqual([`install -d -m 0755 -- /etc/${exe}`, 'file']);
    const file = planned.operations[1];
    const body = file?.kind === 'file' ? (file.body ?? '') : '';
    expect(ProvisionProfileSchema.parse(JSON.parse(body))).toEqual(profile);
    expect(Object.keys(JSON.parse(body) as object)).toEqual(
      Object.keys(ProvisionProfileSchema.parse(profile)),
    );
    expect(() => checkOperations(asOperations(planned.operations))).not.toThrow();
  });
});

describe('the modules’ checks', () => {
  it('finds the base tools that are missing, and is done once all are there', () => {
    expect(check('base')).toMatchObject({ done: false, found: '5 of 7 packages installed' });
    expect(check('base', { facts: facts(installed('unzip', 'acl')) })).toMatchObject({ done: true });
    expect(check('base')?.requests).toEqual([{ area: 'provision', step: 'base' }]);
  });

  it('is done with a service only once its unit is enabled, or active for fail2ban', () => {
    const units = (name: string, state: { enabled: boolean; active: boolean }) => ({
      ...installed(name),
      units: new Map([[name, state]]),
    });
    expect(check('nginx')).toMatchObject({ done: false, found: 'nginx isn’t installed' });
    expect(check('nginx', { facts: facts(installed('nginx')) })).toMatchObject({
      done: false,
      found: 'nginx installed, not enabled',
    });
    expect(check('nginx', { facts: facts(units('nginx', { enabled: true, active: false })) })).toMatchObject({
      done: true,
      found: 'nginx installed',
    });
    expect(
      check('supervisor', { facts: facts(units('supervisor', { enabled: true, active: true })) })?.done,
    ).toBe(true);
    expect(check('certbot', { facts: facts(installed('certbot')) })?.done).toBe(true);
    // fail2ban is off unless the profile turns it on (Q13).
    expect(check('fail2ban')).toBeNull();
    const on = { ...profile, fail2ban: true };
    expect(
      check('fail2ban', { profile: on, facts: facts(units('fail2ban', { enabled: true, active: false })) })
        ?.done,
    ).toBe(false);
    expect(
      check('fail2ban', { profile: on, facts: facts(units('fail2ban', { enabled: true, active: true })) })
        ?.done,
    ).toBe(true);
  });

  it('adds swap only where there is none, and refuses btrfs', () => {
    expect(check('swap')).toMatchObject({
      done: false,
      found: 'No swap',
      requests: [{ area: 'provision', step: 'swap', mib: 2048 }],
    });
    expect(check('swap', { facts: facts({ swapKb: 1_048_576 }) })).toMatchObject({
      done: true,
      found: '1.0 GiB of swap is active',
    });
    expect(check('swap', { profile: { ...profile, swapMiB: 0 } })).toBeNull();
    expect(() => check('swap', { facts: facts({ rootFs: 'btrfs' }) })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'swapUnsupported' } }),
    );
    // A btrfs Server with swap already has what the module adds.
    expect(check('swap', { facts: facts({ rootFs: 'btrfs', swapKb: 1024 }) })?.done).toBe(true);
  });

  // Review of #330 (S2): a swap file never takes the room the Server needs: a quarter of what is free, or 2 GiB.
  it('refuses a swap file larger than the free disk can spare', () => {
    const disk = (freeKb: number) => ({ ...probe, disk: { totalKb: 40_000_000, freeKb } });
    const gib = 1024 * 1024;
    const swap = (swapMiB: number, freeKb: number) => () =>
      check('swap', { profile: { ...profile, swapMiB }, probe: disk(freeKb) });
    expect(swap(2048, 4 * gib)()?.done).toBe(false); // 4 GiB free: 2 GiB kept, 2 GiB for swap
    expect(swap(2049, 4 * gib)).toThrow(expect.objectContaining({ data: { reason: 'swapUnsupported' } }));
    expect(swap(65_536, gib)).toThrow(expect.objectContaining({ data: { reason: 'swapUnsupported' } }));
    expect(swap(9216, 12 * gib)()?.done).toBe(false); // 12 GiB free: a quarter, 3 GiB, kept
    expect(swap(9217, 12 * gib)).toThrow(expect.objectContaining({ data: { reason: 'swapUnsupported' } }));
    // Swap already there plans nothing, so nothing is refused.
    expect(
      check('swap', {
        profile: { ...profile, swapMiB: 65_536 },
        probe: disk(gib),
        facts: facts({ swapKb: 1 }),
      })?.done,
    ).toBe(true);
  });

  it('reads UTC and Etc/UTC as one zone, and refuses a zone the Server doesn’t know', () => {
    expect(check('time')).toMatchObject({ done: true, found: 'Time zone Etc/UTC, NTP on' });
    expect(check('time', { facts: facts({ ntp: false }) })?.done).toBe(false);
    expect(check('time', { profile: { ...profile, timezone: 'Europe/Berlin' } })).toMatchObject({
      done: false,
      requests: [{ area: 'provision', step: 'time', timezone: 'Europe/Berlin' }],
    });
    expect(() => check('time', { facts: facts({ zoneKnown: false }) })).toThrow(
      expect.objectContaining({ data: { reason: 'timezoneUnknown' } }),
    );
  });

  it('is done with unattended upgrades once installed and its file is as rendered', () => {
    const planned = plan({
      area: 'provision',
      step: 'unattendedUpgrades',
      origins: ['ondrejPhp', 'nodesource'],
    });
    const body = planned.operations.flatMap((op) => (op.kind === 'file' ? [op.body ?? ''] : []))[0]!;
    const live = managed(PROVISION_PATHS.autoUpgrades, body);
    const ready = facts(installed('unattended-upgrades'));
    expect(check('unattendedUpgrades', { facts: ready, live })?.done).toBe(true);
    expect(check('unattendedUpgrades', { live })?.done).toBe(false);
    expect(check('unattendedUpgrades', { facts: ready })?.done).toBe(false);
    // Without NodeSource, the file names only the PHP PPA, so the one above is out of date.
    const archive = { ...profile, node: { source: 'archive' } as const };
    expect(check('unattendedUpgrades', { profile: archive, facts: ready, live })).toMatchObject({
      done: false,
      requests: [{ area: 'provision', step: 'unattendedUpgrades', origins: ['ondrejPhp'] }],
    });
    expect(check('unattendedUpgrades', { profile: { ...profile, unattendedUpgrades: false } })).toBeNull();
    expect(PROVISION_MODULE_CHECKS.unattendedUpgrades?.paths?.(profile)).toEqual([
      PROVISION_PATHS.autoUpgrades,
    ]);
  });

  it('is done with the profile once the Server records exactly this one', () => {
    const planned = plan({ area: 'provision', step: 'profile', profile });
    const body = planned.operations.flatMap((op) => (op.kind === 'file' ? [op.body ?? ''] : []))[0]!;
    expect(check('profile', { live: managed(PROVISION_PATHS.profile, body) })?.done).toBe(true);
    expect(check('profile')).toMatchObject({ done: false, found: 'No profile recorded' });
    expect(
      check('profile', {
        profile: { ...profile, swapMiB: 4096 },
        live: managed(PROVISION_PATHS.profile, body),
      }),
    ).toMatchObject({ done: false, found: 'A profile is recorded' });
  });
});
