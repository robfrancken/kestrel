import type { DbPrincipal, PrivilegeGrant } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { accessOf, cannotDo } from '../composables/format';

// UI-27 (board NebUsers): an account's access in one word, from what the list and the database's grants say.

const principal = (name: string, more: Partial<DbPrincipal> = {}): DbPrincipal => ({
  name,
  host: null,
  kind: 'user',
  canLogin: true,
  attributes: {},
  memberOf: [],
  passwordExpiresAt: null,
  locked: null,
  ...more,
});

const grant = (name: string, privilege: string): PrivilegeGrant => ({
  principal: { name },
  privilege,
  grantable: false,
  grantor: null,
  object: { kind: 'schema', name: 'public', pattern: '*' },
});

describe('accessOf', () => {
  const grants = [
    grant('shop_ro', 'SELECT'),
    grant('shop_app', 'SELECT'),
    grant('shop_app', 'UPDATE'),
    grant('migrations', 'CREATE'),
    grant('migrations', 'SELECT'),
  ];

  it('reads a superuser as the owner, whatever it was granted', () => {
    expect(accessOf(principal('postgres', { attributes: { superuser: true } }), grants)).toBe('owner');
  });

  it('reads schema rights, then writes, then reads alone', () => {
    expect(accessOf(principal('migrations'), grants)).toBe('schema');
    expect(accessOf(principal('shop_app'), grants)).toBe('readWrite');
    expect(accessOf(principal('shop_ro'), grants)).toBe('readOnly');
  });

  it('says nothing without grants, or before they are read', () => {
    expect(accessOf(principal('nobody'), grants)).toBeNull();
    expect(accessOf(principal('shop_ro'), null)).toBeNull();
  });

  it('matches MySQL accounts by host too', () => {
    const mysql = [{ ...grant('app', 'INSERT'), principal: { name: 'app', host: '%' } }];
    expect(accessOf(principal('app', { host: '%' }), mysql)).toBe('readWrite');
    expect(accessOf(principal('app', { host: 'localhost' }), mysql)).toBeNull();
  });
});

describe('cannotDo', () => {
  it('names what a read-only account and a writer cannot change, and nothing for the owner or schema rights', () => {
    expect(cannotDo('readOnly')).toEqual(['changeAnything']);
    expect(cannotDo('readWrite')).toEqual(['changeSchema']);
    expect(cannotDo('schema')).toEqual([]);
    expect(cannotDo('owner')).toEqual([]);
    expect(cannotDo(null)).toEqual([]);
  });
});
