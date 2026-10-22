import { GRANTS_MAX, PRINCIPALS_MAX, type DbPrincipal, type PrivilegeGrant } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { withMembers } from '../activity/support';
import { setupUsers } from './support';

// users.list and users.privileges (WP 5.11 plan §2.3, Task 4.1): the driver's reads in one app slot of the
// connection's meta session (another database's on browse), the connection's own account marked, users first,
// capped, and the account's limit passed through.

const principal = (name: string, overrides: Partial<DbPrincipal> = {}): DbPrincipal => ({
  name,
  host: null,
  kind: 'user',
  canLogin: true,
  attributes: {},
  memberOf: [],
  passwordExpiresAt: null,
  locked: null,
  ...overrides,
});

const grant = (name: string, overrides: Partial<PrivilegeGrant> = {}): PrivilegeGrant => ({
  principal: { name },
  privilege: 'SELECT',
  grantable: false,
  grantor: 'postgres',
  object: {
    kind: 'object',
    ref: { connectionId: '', database: 'postgres', schema: 'public', name: 'orders', kind: 'table' },
  },
  ...overrides,
});

describe('users.list', () => {
  it('marks the account the connection signs in as', async () => {
    const t = await setupUsers();
    const { items, limitedBy } = await t.list();
    expect(items.filter((item) => item.current).map((item) => item.name)).toEqual(['alice']);
    expect(items.find((item) => item.name === 'postgres')?.current).toBeUndefined();
    expect(limitedBy).toBeNull();
  });

  it('lists users first, then by name and host', async () => {
    const t = await setupUsers({
      descriptor: withMembers(() => ({
        principals: () =>
          Promise.resolve([
            principal('readers', { kind: 'role', canLogin: false }),
            principal('bob', { host: 'localhost' }),
            principal('bob', { host: '%' }),
            principal('alice'),
          ]),
      })),
    });
    const { items } = await t.list();
    expect(items.map((item) => [item.name, item.host])).toEqual([
      ['alice', null],
      ['bob', '%'],
      ['bob', 'localhost'],
      ['readers', null],
    ]);
  });

  it('caps the list and says so', async () => {
    const many = Array.from({ length: PRINCIPALS_MAX + 1 }, (_, i) =>
      principal(`u${String(i).padStart(5, '0')}`),
    );
    const t = await setupUsers({
      descriptor: withMembers(() => ({ principals: () => Promise.resolve(many) })),
    });
    const { items, truncated } = await t.list();
    expect(items).toHaveLength(PRINCIPALS_MAX);
    expect(truncated).toBe(true);
  });

  it('passes on what limits the list', async () => {
    const t = await setupUsers({
      descriptor: withMembers(() => ({
        currentAccount: () =>
          Promise.resolve({ principal: { name: 'alice' }, limitedBy: 'SELECT on mysql.user' }),
      })),
    });
    expect((await t.list()).limitedBy).toBe('SELECT on mysql.user');
  });

  it('reads as the app, on the meta session, in the console log', async () => {
    const t = await setupUsers();
    await t.list();
    const reads = t.consoleEntries('app').filter((entry) => /principals|currentAccount/.test(entry.sql));
    expect(reads.length).toBeGreaterThanOrEqual(2);
    expect(new Set(reads.map((entry) => entry.sessionKey))).toEqual(new Set(['meta']));
  });

  it('answers UNSUPPORTED on a driver without the users features', async () => {
    const t = await setupUsers({
      descriptor: withMembers((fake) => ({
        capabilitiesFor: (server) => ({ ...fake.descriptor.capabilitiesFor(server), features: [] }),
      })),
    });
    for (const call of [t.list(), t.privileges(), t.preview([{ kind: 'dropPrincipal', name: 'x' }])])
      await expect(call).rejects.toMatchObject({
        code: 'UNSUPPORTED',
        message: 'Fake has no users or roles to manage.',
      });
    await expect(t.apply([{ kind: 'dropPrincipal', name: 'x' }])).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
  });
});

describe('users.privileges', () => {
  it('passes the scope on and fills each object’s connection id', async () => {
    const t = await setupUsers();
    t.fake.server.grants.push(grant('alice'), grant('bob'));
    const { items, truncated } = await t.privileges({ principal: { name: 'alice' } });
    expect(truncated).toBe(false);
    expect(
      items.map((item) => [
        item.principal.name,
        item.object.kind === 'object' ? item.object.ref.connectionId : null,
      ]),
    ).toEqual([['alice', 'conn-1']]);
  });

  it('reads another database’s grants on a session in that database', async () => {
    const t = await setupUsers({ fake: { databases: ['postgres', 'analytics'] } });
    await t.privileges({
      object: { connectionId: 'conn-1', database: null, schema: null, name: 'analytics', kind: 'database' },
    });
    const read = t.consoleEntries('app').find((entry) => /privileges/.test(entry.sql));
    expect(read?.sessionKey).toBe('browse');
    await t.privileges({ principal: { name: 'alice' } });
    expect(
      t
        .consoleEntries('app')
        .filter((entry) => /privileges/.test(entry.sql))
        .at(-1)?.sessionKey,
    ).toBe('meta');
  });

  it('caps the grants and says so', async () => {
    const many = Array.from({ length: GRANTS_MAX + 1 }, () => grant('alice'));
    const t = await setupUsers({
      descriptor: withMembers(() => ({ privileges: () => Promise.resolve(many) })),
    });
    const { items, truncated } = await t.privileges();
    expect(items).toHaveLength(GRANTS_MAX);
    expect(truncated).toBe(true);
  });
});
