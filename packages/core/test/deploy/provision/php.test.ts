import type { ServerPhp } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { PROVISION_MODULE_CHECKS } from '#core/applets/deploy/changes/areas/provision';
import type { ModuleInput } from '#core/applets/deploy/changes/areas/provision/module';
import { facts, probe, profile, server } from './fixtures';

// The `php` module (deploy Phase 3 plan §3.4, PR 6): Phase 2's own `php install` for each version the profile names
// that isn't there with its FPM running, then `php cliDefault` when the CLI isn't the profile's. The ondrej PPA builds
// for Ubuntu 24.04 only; on 26.04 a missing version is `phpUnavailable`, naming the release (Q8).

const php = (...versions: [string, ServerPhp['fpm'], boolean?][]): ServerPhp[] =>
  versions.map(([version, fpm, cliDefault = false]) => ({ version, fpm, cliDefault }));

const check = (input: Partial<ModuleInput> = {}) =>
  PROVISION_MODULE_CHECKS.php!.check({ server, probe, profile, facts: facts(), live: new Map(), ...input });

describe('the php module', () => {
  it('installs each missing version, then sets the CLI default', () => {
    const wanted = { ...profile, php: ['8.3', '8.4'], cliDefault: '8.4' };
    const found = check({ profile: wanted });
    expect(found).toMatchObject({
      done: false,
      found: 'No PHP',
      requests: [
        { area: 'php', version: '8.3', action: 'install' },
        { area: 'php', version: '8.4', action: 'install' },
        { area: 'php', version: '8.4', action: 'cliDefault' },
      ],
    });
    // The CLI default plans against the versions the module installs first: Phase 2 refuses one not installed.
    expect(found?.probe?.php.map((p) => p.version)).toEqual(['8.3', '8.4']);
  });

  it('plans only what is missing, and nothing once every version runs and the CLI is the profile’s', () => {
    const wanted = { ...profile, php: ['8.3', '8.4'], cliDefault: '8.4' };
    const some = { ...probe, php: php(['8.3', 'active', true]) };
    expect(check({ profile: wanted, probe: some })?.requests).toEqual([
      { area: 'php', version: '8.4', action: 'install' },
      { area: 'php', version: '8.4', action: 'cliDefault' },
    ]);
    const all = { ...probe, php: php(['8.3', 'active'], ['8.4', 'active', true]) };
    expect(check({ profile: wanted, probe: all })).toMatchObject({ done: true, found: 'PHP 8.3, 8.4' });
    // An FPM that isn't running is installed again, which enables and starts it.
    const stopped = { ...probe, php: php(['8.3', 'inactive'], ['8.4', 'active', true]) };
    expect(check({ profile: wanted, probe: stopped })?.requests).toEqual([
      { area: 'php', version: '8.3', action: 'install' },
    ]);
    // Another CLI default is changed; the versions the profile doesn't name stay.
    const other = { ...probe, php: php(['8.2', 'active', true], ['8.3', 'active'], ['8.4', 'active']) };
    expect(check({ profile: wanted, probe: other })?.requests).toEqual([
      { area: 'php', version: '8.4', action: 'cliDefault' },
    ]);
  });

  it('refuses a version the PPA has no build of for this release, naming it (Q8)', () => {
    const resolute = { ...probe, os: { id: 'ubuntu', version: '26.04', pretty: 'Ubuntu 26.04 LTS' } };
    expect(() => check({ probe: resolute })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'phpUnavailable' } }),
    );
    expect(() => check({ probe: resolute })).toThrow(/Ubuntu 26\.04/);
    // Review of #343 (B1): partly there (the CLI alone, or an FPM not running) still needs the PPA: refused.
    for (const fpm of ['missing', 'inactive'] as const) {
      const partly = { ...resolute, php: php(['8.4', fpm, true]) };
      expect(() => check({ probe: partly }), fpm).toThrow(
        expect.objectContaining({ data: { reason: 'phpUnavailable' } }),
      );
      expect(() => check({ probe: partly }), fpm).toThrow(
        expect.objectContaining({ hint: expect.stringContaining('php8.4-fpm') as unknown }),
      );
    }
    // Installed already, by hand or from packages.sury.org: nothing to install, nothing refused.
    const installed = { ...resolute, php: php(['8.4', 'active', true]) };
    expect(check({ probe: installed })?.done).toBe(true);
    // A version the PPA doesn't build for 24.04 either.
    expect(() => check({ profile: { ...profile, php: ['9.0'], cliDefault: '9.0' } })).toThrow(
      expect.objectContaining({ data: { reason: 'phpUnavailable' } }),
    );
    expect(check({ profile: { ...profile, php: ['5.6'], cliDefault: '5.6' } })?.done).toBe(false);
  });
});
