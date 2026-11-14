import type { DbPrincipal, ObjectRef, PrivilegeGrant, SecurityCapabilities } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { cellKey, type StagedChange } from '../composables/changes';
import {
  accountRows,
  cellState,
  grantsIn,
  objectRows,
  toggleCells,
  toggleOption,
} from '../composables/matrix';
import { createSecretBox } from '../composables/secrets';

// The privileges matrix (WP 5.11 plan §2.9): rows for each level the driver lists, cells saying their state (direct,
// with the grant option, through a role, staged), and toggles that stage or unstage grants and revokes.

const levels = (on: string[]) =>
  on.map((level) => ({ on: level, privileges: ['SELECT', 'INSERT', 'USAGE'] }));
const security = (privileges: string[], hosts = false): SecurityCapabilities => ({
  hosts,
  attributes: [],
  membership: { admin: true, inherit: true, set: true },
  config: true,
  dropOwned: true,
  privileges: levels(privileges) as SecurityCapabilities['privileges'],
  templates: [],
});
const ref = (name: string, kind: ObjectRef['kind'] = 'table'): ObjectRef => ({
  connectionId: 'c1',
  database: 'shop',
  schema: 'public',
  name,
  kind,
});
const principal = (name: string, memberOf: DbPrincipal['memberOf'] = []): DbPrincipal => ({
  name,
  host: null,
  kind: 'user',
  canLogin: true,
  attributes: {},
  memberOf,
  passwordExpiresAt: null,
  locked: null,
});
const onTable = (
  name: string,
  privilege: string,
  overrides: Partial<PrivilegeGrant> = {},
): PrivilegeGrant => ({
  principal: { name },
  privilege,
  grantable: false,
  grantor: 'postgres',
  object: { kind: 'object', ref: ref('orders') },
  ...overrides,
});

describe('accountRows', () => {
  it('has a row for each level the engine has: Postgres', () => {
    const rows = accountRows({
      principal: { name: 'app' },
      security: security(['database', 'schema', 'schemaObjects', 'table', 'view', 'sequence']),
      scope: { database: 'shop', schema: 'public' },
      objects: [ref('orders'), ref('v', 'view'), ref('orders_id_seq', 'sequence'), ref('f', 'function')],
      grants: [],
    });
    expect(rows.map((row) => row.label)).toEqual([
      { kind: 'database', name: 'shop' },
      { kind: 'schema', name: 'public' },
      { kind: 'schemaObjects', name: 'public' },
      { kind: 'object', name: 'orders' },
      { kind: 'object', name: 'v' },
      { kind: 'object', name: 'orders_id_seq' },
    ]);
  });

  it('has the server, the database and its wildcard patterns: MySQL', () => {
    const rows = accountRows({
      principal: { name: 'app', host: '%' },
      security: security(['global', 'database', 'table'], true),
      scope: { database: 'shop', schema: null },
      objects: [{ ...ref('orders'), schema: null }],
      grants: [
        {
          principal: { name: 'other', host: '%' },
          privilege: 'SELECT',
          grantable: false,
          grantor: null,
          object: { kind: 'database', name: null, pattern: 'shop\\_%' },
        },
      ],
    });
    expect(rows.map((row) => row.label)).toEqual([
      { kind: 'server', name: '' },
      { kind: 'database', name: 'shop' },
      { kind: 'pattern', name: 'shop\\_%' },
      { kind: 'object', name: 'orders' },
    ]);
  });
});

describe('cellState', () => {
  const [row] = accountRows({
    principal: { name: 'app' },
    security: security(['table']),
    scope: { database: 'shop', schema: 'public' },
    objects: [ref('orders')],
    grants: [],
  });
  if (!row) throw new Error('expected a row');
  const principals = [
    principal('app', [{ role: 'readers', admin: false, inherit: true, set: true }]),
    principal('readers'),
  ];
  const state = (grants: PrivilegeGrant[], privilege: string, changes: StagedChange[] = []) =>
    cellState(row, privilege, { grants, principals, changes });

  it('says granted, grantable, through a role, through PUBLIC, or none', () => {
    expect(state([onTable('app', 'SELECT')], 'SELECT')).toEqual({ state: 'granted', via: null });
    expect(state([onTable('app', 'SELECT', { grantable: true })], 'SELECT')).toEqual({
      state: 'grantable',
      via: null,
    });
    expect(state([onTable('readers', 'SELECT')], 'SELECT')).toEqual({ state: 'inherited', via: 'readers' });
    expect(state([onTable('public', 'SELECT')], 'SELECT')).toEqual({ state: 'inherited', via: 'public' });
    expect(state([], 'SELECT')).toEqual({ state: 'none', via: null });
  });

  it('follows inherit: a role whose privileges aren’t inherited doesn’t count', () => {
    const noInherit = [
      principal('app', [{ role: 'readers', admin: false, inherit: false, set: true }]),
      principal('readers'),
    ];
    expect(
      cellState(row, 'SELECT', {
        grants: [onTable('readers', 'SELECT')],
        principals: noInherit,
        changes: [],
      }),
    ).toEqual({
      state: 'none',
      via: null,
    });
  });

  it('shows what is staged before what is there', () => {
    const box = createSecretBox();
    const staged = toggleCells(
      [],
      [{ row, privilege: 'SELECT' }],
      { grants: [onTable('app', 'SELECT')], principals, changes: [] },
      box,
    );
    expect(state([onTable('app', 'SELECT')], 'SELECT', staged)).toEqual({ state: 'stagedRevoke', via: null });
  });
});

describe('toggles', () => {
  const [row] = accountRows({
    principal: { name: 'app' },
    security: security(['table']),
    scope: { database: 'shop', schema: 'public' },
    objects: [ref('orders')],
    grants: [],
  });
  if (!row) throw new Error('expected a row');
  const ctx = (grants: PrivilegeGrant[], changes: StagedChange[] = []) => ({
    grants,
    principals: [principal('app')],
    changes,
  });
  const box = createSecretBox();

  it('stages a grant, and a second toggle unstages it', () => {
    const once = toggleCells([], [{ row, privilege: 'SELECT' }], ctx([]), box);
    expect(once.map((change) => change.op)).toEqual([
      {
        kind: 'grant',
        grants: [
          expect.objectContaining({ principal: { name: 'app' }, privilege: 'SELECT', grantable: false }),
        ],
      },
    ]);
    expect(toggleCells(once, [{ row, privilege: 'SELECT' }], ctx([], once), box)).toEqual([]);
  });

  it('grants every selected cell, or revokes them all when all are granted', () => {
    const cells = ['SELECT', 'INSERT'].map((privilege) => ({ row, privilege }));
    const granted = toggleCells([], cells, ctx([onTable('app', 'SELECT')]), box);
    expect(granted.map((change) => change.op.kind)).toEqual(['grant']);
    expect(granted[0]?.key).toBe(cellKey({ name: 'app' }, row.target, 'INSERT'));
    const revoked = toggleCells([], cells, ctx([onTable('app', 'SELECT'), onTable('app', 'INSERT')]), box);
    expect(revoked.map((change) => change.op.kind)).toEqual(['revoke', 'revoke']);
  });

  it('toggles the grant option alone', () => {
    const cell = { row, privilege: 'SELECT' };
    expect(toggleOption([], cell, ctx([onTable('app', 'SELECT')]), box)[0]?.op).toMatchObject({
      kind: 'grant',
      grants: [{ grantable: true }],
    });
    expect(
      toggleOption([], cell, ctx([onTable('app', 'SELECT', { grantable: true })]), box)[0]?.op,
    ).toMatchObject({
      kind: 'revoke',
      grants: [{ grantable: true }],
    });
  });
});

describe('objectRows', () => {
  it('has a row for each account, on one object', () => {
    const rows = objectRows({
      object: ref('orders'),
      security: security(['table']),
      principals: [principal('app'), principal('readers')],
    });
    expect(rows.map((row) => row.principal.name)).toEqual(['app', 'readers']);
    expect(rows[0]?.privileges).toEqual(['SELECT', 'INSERT', 'USAGE']);
  });
});

describe('grantsIn', () => {
  it('places a schema grant that names no database in the database it was read in', () => {
    const grant = (object: PrivilegeGrant['object']): PrivilegeGrant => ({
      principal: { name: 'app' },
      privilege: 'USAGE',
      grantable: false,
      grantor: null,
      object,
    });
    const listed = [
      grant({ kind: 'schema', name: 'public', pattern: null }),
      grant({ kind: 'schema', name: 'sales', pattern: null, database: 'crm' }),
      grant({ kind: 'database', name: 'shop', pattern: null }),
    ];
    expect(grantsIn(listed, 'shop').map((found) => found.object)).toEqual([
      { kind: 'schema', name: 'public', pattern: null, database: 'shop' },
      { kind: 'schema', name: 'sales', pattern: null, database: 'crm' },
      { kind: 'database', name: 'shop', pattern: null },
    ]);
  });
});
