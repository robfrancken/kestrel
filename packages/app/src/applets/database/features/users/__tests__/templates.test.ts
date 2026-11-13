import type { SecurityCapabilities, SecurityTemplateSpec } from '@suite/contracts';
import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { cellKey, operationsOf } from '../composables/changes';
import { createSecretBox } from '../composables/secrets';
import { missingScope, stageTemplate, templateOperations, templateWarning } from '../composables/templates';
import { disposeUsersTabs } from '../stores/users';
import { byTestId, CONNECTION_IDS, mountUsers, one, openUsers, until } from './helpers';
import { off } from '#app/shell/__tests__/tooltip';

// Account templates (WP 5.11 plan §2.9, Task 7.1): a preset creates a login account and grants it what it lists in the
// chosen scope; a bundle grants to an account that exists. Only privileges the driver lists for the level are staged.

const security = (privileges: SecurityCapabilities['privileges']): SecurityCapabilities => ({
  hosts: false,
  attributes: [],
  membership: { admin: true, inherit: false, set: false },
  config: false,
  dropOwned: false,
  privileges,
  templates: [],
});

const POSTGRES = security([
  { on: 'database', privileges: ['CONNECT', 'CREATE', 'TEMPORARY'] },
  { on: 'schema', privileges: ['USAGE', 'CREATE'] },
  { on: 'schemaObjects', privileges: ['SELECT', 'INSERT', 'USAGE'] },
]);
const MYSQL = {
  ...security([
    { on: 'global', privileges: ['PROCESS', 'RELOAD', 'SELECT'] },
    { on: 'database', privileges: ['SELECT', 'SHOW VIEW', 'INSERT'] },
  ]),
  hosts: true,
};

const readOnlyPostgres: SecurityTemplateSpec = {
  id: 'readOnly',
  label: 'Read-only app user',
  scope: 'schema',
  createsUser: true,
  grants: [
    { on: 'database', privileges: ['CONNECT'] },
    { on: 'schema', privileges: ['USAGE'] },
    { on: 'schemaObjects', privileges: ['SELECT'] },
  ],
};
const readOnlyMysql: SecurityTemplateSpec = {
  id: 'readOnly',
  label: 'Read-only app user',
  scope: 'database',
  createsUser: true,
  grants: [{ on: 'database', privileges: ['SELECT', 'SHOW VIEW'] }],
};
const processAdmin: SecurityTemplateSpec = {
  id: 'processAdmin',
  label: 'Process admin',
  scope: 'server',
  createsUser: false,
  grants: [{ on: 'global', privileges: ['PROCESS', 'CONNECTION_ADMIN'] }],
};

const grant = (principal: { name: string; host?: string }, privilege: string, object: unknown) => ({
  principal,
  privilege,
  grantable: false,
  grantor: null,
  object,
});

describe('templateOperations', () => {
  it('read-only app user on Postgres: the role, CONNECT, USAGE and SELECT on every table in the schema', () => {
    const account = { name: 'shop_ro' };
    expect(
      templateOperations(
        readOnlyPostgres,
        { scope: { database: 'shop', schema: 'public' }, account, secretId: 'secret-1' },
        POSTGRES,
      ),
    ).toEqual([
      {
        kind: 'createPrincipal',
        principal: { name: 'shop_ro', kind: 'user', canLogin: true, attributes: {}, password: '' },
      },
      {
        kind: 'grant',
        grants: [
          grant(account, 'CONNECT', { kind: 'database', name: 'shop', pattern: null }),
          grant(account, 'USAGE', { kind: 'schema', name: 'public', pattern: null, database: 'shop' }),
          grant(account, 'SELECT', { kind: 'schema', name: 'public', pattern: '*', database: 'shop' }),
        ],
      },
    ]);
  });

  it('read-only app user on MySQL: the account, then SELECT and SHOW VIEW on shop.*', () => {
    const account = { name: 'shop_ro', host: '%' };
    expect(
      templateOperations(
        readOnlyMysql,
        { scope: { database: 'shop', schema: null }, account, secretId: null },
        MYSQL,
      ),
    ).toEqual([
      {
        kind: 'createPrincipal',
        principal: { name: 'shop_ro', host: '%', kind: 'user', canLogin: true, attributes: {} },
      },
      {
        kind: 'grant',
        grants: [
          grant(account, 'SELECT', { kind: 'database', name: 'shop', pattern: null }),
          grant(account, 'SHOW VIEW', { kind: 'database', name: 'shop', pattern: null }),
        ],
      },
    ]);
  });

  it('a bundle grants to an existing account, leaving out what the server doesn’t list', () => {
    const account = { name: 'ops', host: 'localhost' };
    expect(
      templateOperations(
        processAdmin,
        { scope: { database: null, schema: null }, account, secretId: null },
        MYSQL,
      ),
    ).toEqual([
      { kind: 'grant', grants: [grant(account, 'PROCESS', { kind: 'global', name: null, pattern: null })] },
    ]);
  });
});

describe('missingScope', () => {
  it('asks for the database, then the schema, only where the template grants there', () => {
    expect(missingScope(readOnlyPostgres, { database: null, schema: null })).toBe('database');
    expect(missingScope(readOnlyPostgres, { database: 'shop', schema: null })).toBe('schema');
    expect(missingScope(readOnlyPostgres, { database: 'shop', schema: 'public' })).toBeNull();
    expect(missingScope(readOnlyMysql, { database: 'shop', schema: null })).toBeNull();
    expect(missingScope(processAdmin, { database: null, schema: null })).toBeNull();
  });
});

describe('templateWarning', () => {
  const server = (engine: string, serverVersionNumber: number | null) => ({ engine, serverVersionNumber });

  it('warns that PUBLIC can still create in public and run functions on Postgres 14 and older', () => {
    expect(templateWarning(readOnlyPostgres, server('postgres', 140011))).toBe('publicCanCreate');
    expect(templateWarning(readOnlyPostgres, server('postgres', 90624))).toBe('publicCanCreate');
  });

  it('says nothing from Postgres 15, on another engine, for another template or an unknown version', () => {
    expect(templateWarning(readOnlyPostgres, server('postgres', 150000))).toBeNull();
    expect(templateWarning(readOnlyMysql, server('mysql', 80036))).toBeNull();
    expect(templateWarning(processAdmin, server('postgres', 140011))).toBeNull();
    expect(templateWarning(readOnlyPostgres, server('postgres', null))).toBeNull();
    expect(templateWarning(readOnlyPostgres, null)).toBeNull();
  });
});

describe('stageTemplate', () => {
  it('stages the account and one change per cell, so the matrix shows them and the password stays in the box', () => {
    const box = createSecretBox();
    const secretId = box.put('s3cret-pass');
    const account = { name: 'shop_ro', host: '%' };
    const changes = stageTemplate(
      [],
      readOnlyMysql,
      { scope: { database: 'shop', schema: null }, account, secretId },
      MYSQL,
      box,
    );
    expect(changes.map((change) => change.key)).toEqual([
      JSON.stringify(['create', JSON.stringify(['shop_ro', '%'])]),
      cellKey(account, { kind: 'database', name: 'shop', pattern: null }, 'SELECT'),
      cellKey(account, { kind: 'database', name: 'shop', pattern: null }, 'SHOW VIEW'),
    ]);
    expect(JSON.stringify(changes)).not.toContain('s3cret-pass');
    const { operations } = operationsOf(changes, box);
    expect(operations.map((op) => op.kind)).toEqual(['createPrincipal', 'grant']);
    expect(operations[0]).toMatchObject({ principal: { password: 's3cret-pass' } });
    expect(operations[1]).toMatchObject({ grants: [{ privilege: 'SELECT' }, { privilege: 'SHOW VIEW' }] });
  });
});

describe('From template… in the tab', () => {
  const PASSWORD = 'Corr3ct-horse-battery';
  let app: TestApp | null = null;
  afterEach(() => {
    app?.unmount();
    app = null;
    disposeUsersTabs();
    vi.restoreAllMocks();
  });

  function type(id: string, text: string): void {
    const input = one(id) as HTMLInputElement;
    input.value = text;
    input.dispatchEvent(new Event('input'));
  }

  it('the preview lists every statement before anything runs', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    const sent = vi.spyOn(app.transport(), 'send');
    // UI-15: From a template… sits in the header's ··· menu.
    const more = one('users.header.more');
    more.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    more.click();
    await until(() => byTestId('users.toolbar.template').length > 0);
    one('users.toolbar.template').click();
    await until(() => byTestId('users.template.dialog').length > 0);
    // The scope is the privileges view's: it loads when the dialog opens.
    await until(() => tab.payload.value.schema !== null);
    expect(one('users.template.list').textContent).toContain('Read-only app user');
    expect(off('users.template.stage')).toBe(true);
    expect(one('users.template.disabledReason').textContent).toContain('Type a name first');
    type('users.template.name', 'shop_reader');
    await flushPromises();
    // A preset creates a login account: never without a password.
    expect(off('users.template.stage')).toBe(true);
    expect(one('users.template.disabledReason').textContent).toContain('Type or generate a password first');
    type('users.template.password', PASSWORD);
    type('users.template.confirm', PASSWORD);
    await flushPromises();
    one('users.template.stage').click();
    await until(() => byTestId('users.template.dialog').length === 0);
    expect(tab.changes.value.map((change) => change.op.kind)).toEqual([
      'createPrincipal',
      'grant',
      'grant',
      'grant',
    ]);
    tab.dialog.value = 'review';
    await until(() => (byTestId('users.review.statements')[0]?.textContent ?? '') !== '');
    const statements = one('users.review.statements').textContent ?? '';
    expect(statements).toContain('CREATE ROLE "shop_reader" WITH LOGIN PASSWORD <password>');
    expect(statements).toContain('GRANT CONNECT ON DATABASE');
    expect(statements).toContain('GRANT USAGE ON SCHEMA "public"');
    expect(statements).toContain('GRANT SELECT ON ALL TABLES IN SCHEMA "public"');
    const calls = JSON.stringify(sent.mock.calls);
    expect(calls).toContain('users.preview');
    expect(calls).not.toContain('users.apply');
  });

  it('a bundle grants to the account selected in the list', async () => {
    app = await mountUsers(CONNECTION_IDS.devMaria);
    const tab = await openUsers(app);
    tab.select(null);
    tab.dialog.value = 'template';
    await until(() => byTestId('users.template.list').length > 0);
    const list = one('users.template.list') as HTMLSelectElement;
    list.value = 'processAdmin';
    list.dispatchEvent(new Event('change'));
    await flushPromises();
    expect(one('users.template.disabledReason').textContent).toContain('Select the account to grant to');
    expect(byTestId('users.template.name')).toHaveLength(0);
    tab.select({ name: 'shop_app', host: '%' });
    await until(() => byTestId('users.template.disabledReason').length === 0);
    expect(one('users.template.grants').textContent).toContain('Grants to shop_app@%');
    one('users.template.stage').click();
    await until(() => tab.changes.value.length > 0);
    expect(tab.changes.value.map((change) => change.op)).toEqual([
      expect.objectContaining({ kind: 'grant', grants: [expect.objectContaining({ privilege: 'PROCESS' })] }),
      expect.objectContaining({
        kind: 'grant',
        grants: [expect.objectContaining({ privilege: 'CONNECTION ADMIN' })],
      }),
    ]);
  });
});
