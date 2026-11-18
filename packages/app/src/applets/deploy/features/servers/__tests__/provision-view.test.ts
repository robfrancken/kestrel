import { ProvisionProfileSchema, type ProvisionCheck, type ProvisionProfile } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  draftOf,
  fingerprintOf,
  keyToAdd,
  nodeChoiceOf,
  nodeChoices,
  nodeOf,
  profileOf,
  withPhp,
  type ProfileDraft,
} from '../composables/provision';
import { requestLabel, rungLine } from '../composables/view';

// WP 15.19a (deploy Phase 3 plan §3.1, §3.8, PR 7; DEPLOY-31 to DEPLOY-33): the Provision tab's rules, as plain
// functions of the contract's values. The form starts from the profile the Server records, else the suggestion; the
// login's keys are a checklist, one row per key; a pasted key is checked with the contract's own rules before it joins
// the list; and the profile Plan sends is the contract's schema's, or the first field it gets wrong.

const LAPTOP_KEY = 'AAAAC3NzaC1lZDI1NTE5AAAAILbSUuynPOmzFlTpLTR43DeKPIc8F00BIzTjYIjvpcRk';
const LAPTOP_PRINT = 'SHA256:SPqPKhxZhNZ0Qu8A4dz/i+Z8hwEEJbZvqYWRUcM2WS4';
const DESK_KEY = 'AAAAC3NzaC1lZDI1NTE5AAAAIMbSUuynPOmzFlTpLTR43DeKPIc8F00BIzTjYIjvpcRk';
const DESK_PRINT = 'SHA256:85J/LDmSSe2gbvPleXabQO+oIi67P19OsO0CIH8fxn8';
const CI_PRINT = 'SHA256:UH4bHdfA+g2CVgnI35z4ItxzbFyU08BwQN+sCfSA2UA';
const laptop = `ssh-ed25519 ${LAPTOP_KEY} you@this-laptop`;
const desk = `ssh-ed25519 ${DESK_KEY} teammate@desk`;

const SUGGESTED: ProvisionProfile = {
  version: 1,
  php: ['8.4'],
  cliDefault: '8.4',
  database: 'none',
  redis: false,
  node: { source: 'nodesource', major: 24 },
  deployUser: 'deploy',
  authorizedKeys: [laptop],
  rootLogin: 'keys',
  swapMiB: 2048,
  timezone: 'UTC',
  unattendedUpgrades: true,
  fail2ban: false,
};

const check = (overrides: Partial<ProvisionCheck> = {}): ProvisionCheck => ({
  serverId: 'srv_1',
  preconditions: [],
  loginKeys: [
    {
      type: 'ssh-ed25519',
      fingerprint: LAPTOP_PRINT,
      comment: 'you@this-laptop',
      offered: true,
      line: laptop,
    },
    { type: 'ssh-ed25519', fingerprint: CI_PRINT, comment: 'ci', offered: false, line: null },
    // The first key again under another name: one row.
    {
      type: 'ssh-ed25519',
      fingerprint: LAPTOP_PRINT,
      comment: 'you@old-name',
      offered: true,
      line: `ssh-ed25519 ${LAPTOP_KEY} you@old-name`,
    },
  ],
  profile: null,
  suggested: SUGGESTED,
  facts: { memoryKb: 2_014_000, swapKb: 0, rootFs: 'ext4', timezone: 'Etc/UTC', ntp: true, sshPort: 22 },
  warnings: [],
  ...overrides,
});

describe('fingerprintOf', () => {
  it('is OpenSSH’s SHA256 fingerprint: base64 of the key’s SHA-256, without padding', async () => {
    const blob = Uint8Array.from(atob(DESK_KEY), (c) => c.charCodeAt(0));
    expect(await fingerprintOf(blob)).toBe(DESK_PRINT);
  });
});

describe('draftOf', () => {
  it('starts from the suggestion without a recorded profile, each of the login’s keys once', async () => {
    const draft = await draftOf(check());
    expect(draft).toMatchObject({
      php: ['8.4'],
      cliDefault: '8.4',
      node: 'nodesource-24',
      deployUser: 'deploy',
      swapMiB: '2048',
      timezone: 'UTC',
      unattendedUpgrades: true,
      fail2ban: false,
    });
    expect(draft.keys).toEqual([
      {
        line: laptop,
        type: 'ssh-ed25519',
        fingerprint: LAPTOP_PRINT,
        comment: 'you@this-laptop',
        chosen: true,
      },
      // Listed, never chosen: it has options.
      { line: null, type: 'ssh-ed25519', fingerprint: CI_PRINT, comment: 'ci', chosen: false },
    ]);
  });

  it('starts from the profile the Server records, with its keys the login doesn’t have', async () => {
    const recorded = {
      ...SUGGESTED,
      php: ['8.3', '8.4'],
      cliDefault: '8.3',
      authorizedKeys: [desk],
      node: null,
    };
    const draft = await draftOf(check({ profile: recorded }));
    expect(draft.php).toEqual(['8.3', '8.4']);
    expect(draft.cliDefault).toBe('8.3');
    expect(draft.node).toBe('none');
    expect(draft.keys.map((k) => [k.fingerprint, k.chosen])).toEqual([
      [LAPTOP_PRINT, false],
      [CI_PRINT, false],
      [DESK_PRINT, true],
    ]);
    expect(draft.keys[2]?.comment).toBe('teammate@desk');
  });
});

describe('profileOf', () => {
  it('is the contract’s profile, with the chosen keys only', async () => {
    const result = profileOf(await draftOf(check()));
    expect(result).toEqual({ profile: SUGGESTED });
    if ('profile' in result) expect(ProvisionProfileSchema.safeParse(result.profile).success).toBe(true);
  });

  it.each([
    ['deployUser', { deployUser: 'root' }],
    ['deployUser', { deployUser: 'Deploy' }],
    ['swapMiB', { swapMiB: '100' }],
    ['swapMiB', { swapMiB: '2 GiB' }],
    ['timezone', { timezone: 'Mars/Olympus Mons' }],
    ['php', { php: [] as string[] }],
  ] as const)('names %s for a value the contract refuses', async (field, change) => {
    const draft: ProfileDraft = { ...(await draftOf(check())), ...change };
    expect(profileOf(draft)).toEqual({ field });
  });

  it('refuses a profile without a chosen key, which plan would refuse too', async () => {
    const draft = await draftOf(check());
    draft.keys = draft.keys.map((key) => ({ ...key, chosen: false }));
    expect(profileOf(draft)).toEqual({ field: 'authorizedKeys' });
  });

  it('reads swap 0 as no swap file', async () => {
    const result = profileOf({ ...(await draftOf(check())), swapMiB: '0' });
    expect('profile' in result && result.profile.swapMiB).toBe(0);
  });
});

describe('keyToAdd', () => {
  it('adds a pasted key, chosen, with its fingerprint and comment', async () => {
    const rows = (await draftOf(check())).keys;
    expect(await keyToAdd(rows, `  ${desk}\n`)).toEqual({
      row: {
        line: desk,
        type: 'ssh-ed25519',
        fingerprint: DESK_PRINT,
        comment: 'teammate@desk',
        chosen: true,
      },
    });
  });

  it('refuses a key with options, a weak or unknown key, and anything else, before Plan', async () => {
    const rows = (await draftOf(check())).keys;
    expect(await keyToAdd(rows, `from="10.0.0.1" ${desk}`)).toEqual({ issue: 'options' });
    expect(await keyToAdd(rows, `ssh-dss ${DESK_KEY} old`)).toEqual({ issue: 'type' });
    expect(await keyToAdd(rows, 'not a key')).toEqual({ issue: 'format' });
    expect(await keyToAdd(rows, `${laptop}\n${desk}`)).toEqual({ issue: 'format' });
  });

  it('finds a key the list already has, whatever its comment', async () => {
    const rows = (await draftOf(check())).keys;
    expect(await keyToAdd(rows, `ssh-ed25519 ${LAPTOP_KEY} renamed`)).toEqual({ existing: 0 });
  });

  it('refuses a key past the profile’s 20', async () => {
    const row = (await draftOf(check())).keys[0]!;
    const rows = Array.from({ length: 20 }, (_, n) => ({ ...row, fingerprint: `SHA256:${n}` }));
    expect(await keyToAdd(rows, desk)).toEqual({ issue: 'tooMany' });
  });
});

describe('the PHP versions and Node', () => {
  it('keeps the CLI default among the chosen versions', () => {
    const draft = { php: ['8.3', '8.4'], cliDefault: '8.4' };
    expect(withPhp(draft, '8.4', false)).toEqual({ php: ['8.3'], cliDefault: '8.3' });
    expect(withPhp(draft, '8.5', true)).toEqual({ php: ['8.3', '8.4', '8.5'], cliDefault: '8.4' });
    expect(withPhp({ php: [], cliDefault: '8.4' }, '8.2', true)).toEqual({ php: ['8.2'], cliDefault: '8.2' });
  });

  it('reads Node as one choice, and offers a recorded major beside 24 and 22', () => {
    for (const node of [null, { source: 'archive' }, { source: 'nodesource', major: 22 }] as const)
      expect(nodeOf(nodeChoiceOf(node))).toEqual(node);
    expect(nodeChoices('nodesource-24')).toEqual(['nodesource-24', 'nodesource-22', 'archive', 'none']);
    expect(nodeChoices('nodesource-26')).toEqual([
      'nodesource-26',
      'nodesource-24',
      'nodesource-22',
      'archive',
      'none',
    ]);
  });
});

describe('requestLabel and rungLine', () => {
  const t = (key: string, values?: Record<string, unknown>) =>
    values ? `${key}(${Object.values(values).join(',')})` : key;

  it('words a provisioning step, and a PHP or service request with what it names', () => {
    expect(requestLabel(t, { area: 'provision', step: 'base' })).toBe(
      'deploy.changes.area.provision · deploy.provision.step.base',
    );
    expect(requestLabel(t, { area: 'php', version: '8.4', action: 'install' })).toBe(
      'deploy.changes.area.php · deploy.changes.action.install · 8.4',
    );
    expect(requestLabel(t, { area: 'service', service: 'redis', action: 'install' })).toBe(
      'deploy.changes.area.service · deploy.changes.action.install · redis',
    );
  });

  it('names an environment by its Project when it is linked', () => {
    const request = { area: 'site', projectId: 'p1', environmentKey: 'staging', action: 'apply' } as const;
    const linked = [{ projectId: 'p1', projectName: 'shop', environmentKey: 'staging' }];
    expect(requestLabel(t, request, linked)).toBe(
      'deploy.changes.area.site · deploy.changes.action.apply · shop · staging',
    );
  });

  it('says the rung and where it comes from', () => {
    expect(rungLine(t, { rung: 'typed', source: 'default', team: null } as never)).toBe(
      'deploy.changes.rung(deploy.changes.rungName.typed,deploy.changes.rungSource.default)',
    );
    expect(rungLine(t, { rung: 'block', source: 'personal', team: null } as never)).toBe(
      'deploy.changes.blocked(deploy.changes.rungSource.personal)',
    );
  });
});
