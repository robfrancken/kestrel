import type { ServerServiceId } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { PROVISION_MODULE_CHECKS } from '#core/applets/deploy/changes/areas/provision';
import type { ModuleInput } from '#core/applets/deploy/changes/areas/provision/module';
import { facts, probe, profile, server } from './fixtures';

// The database and Redis (deploy Phase 3 plan §3.4, Q3): Phase 2's own `service install`, from Ubuntu's archive with
// its defaults (localhost, socket auth, no password made). Done once the probe finds it installed.

const installed = (...ids: ServerServiceId[]) => ({
  ...probe,
  services: probe.services.map((service) => ({
    ...service,
    installed: ids.includes(service.id),
    active: ids.includes(service.id),
  })),
});

const check = (id: 'database' | 'redis', input: Partial<ModuleInput> = {}) =>
  PROVISION_MODULE_CHECKS[id]!.check({ server, probe, profile, facts: facts(), live: new Map(), ...input });

describe('the database and redis modules', () => {
  it('install the profile’s database through Phase 2’s request, or nothing without one', () => {
    expect(check('database')).toBeNull();
    for (const database of ['mysql', 'mariadb', 'postgresql'] as const) {
      const wanted = { ...profile, database };
      expect(check('database', { profile: wanted })).toMatchObject({
        done: false,
        found: `No ${database}`,
        requests: [{ area: 'service', service: database, action: 'install' }],
      });
      expect(check('database', { profile: wanted, probe: installed(database) })).toMatchObject({
        done: true,
        found: `${database} installed`,
      });
    }
  });

  // Review of #343: apt can remove one MySQL-family server to install the other; PostgreSQL beside either is fine.
  it('refuses MySQL beside MariaDB, and MariaDB beside MySQL', () => {
    expect(() =>
      check('database', { profile: { ...profile, database: 'mysql' }, probe: installed('mariadb') }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'notManaged' } }));
    expect(() =>
      check('database', { profile: { ...profile, database: 'mariadb' }, probe: installed('mysql') }),
    ).toThrow(/MySQL/);
    expect(
      check('database', { profile: { ...profile, database: 'postgresql' }, probe: installed('mysql') })?.done,
    ).toBe(false);
  });

  it('install Redis only when the profile asks for it', () => {
    expect(check('redis')).toBeNull();
    const wanted = { ...profile, redis: true };
    expect(check('redis', { profile: wanted })?.requests).toEqual([
      { area: 'service', service: 'redis', action: 'install' },
    ]);
    expect(check('redis', { profile: wanted, probe: installed('redis') })?.done).toBe(true);
  });
});
