import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { disposeUsersTabs } from '../stores/users';
import { byTestId, CONNECTION_IDS, mountUsers, one, openUsers, rowOf, settle, until } from './helpers';

// The list and the attributes (WP 5.11 plan §2.9): the connection's own account marked, the filter and search, the
// line naming what limits the list, server names as inert text, and an attribute edit staged as one change.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  disposeUsersTabs();
  vi.restoreAllMocks();
});

describe('the account list', () => {
  it('marks the connection’s own account, and filters and searches', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    expect(rowOf('shop_ro')?.textContent).toContain('You');
    tab.update({ filter: 'roles' });
    await flushPromises();
    expect(byTestId('users.list.row').every((row) => row.textContent?.includes('Role'))).toBe(true);
    tab.update({ filter: 'all' });
    tab.search.value = 'shop_a';
    await flushPromises();
    expect(byTestId('users.list.row').map((row) => row.textContent?.trim().split(/\s/)[0])).toEqual([
      'shop_app',
    ]);
  });

  it('marks the selected account with the selection bar, not a fill, so its pills keep their contrast', async () => {
    app = await mountUsers();
    await openUsers(app);
    rowOf('shop_app')?.click();
    await flushPromises();
    const row = rowOf('shop_app');
    expect(row?.getAttribute('aria-selected')).toBe('true');
    expect(row?.className).toContain('var(--selection-bar)');
    expect(row?.className).not.toMatch(/(^|\s)bg-/);
  });

  it('says which privilege limits the list', async () => {
    app = await mountUsers(CONNECTION_IDS.stagingShop);
    await openUsers(app);
    expect(one('users.list.limited').textContent).toContain('SELECT on mysql.user');
  });

  it('shows a hostile account name as text, its bidi override as an escape', async () => {
    app = await mountUsers(CONNECTION_IDS.devMaria);
    const hostile = `evil${String.fromCodePoint(0x202e)}txt.exe<img src=x onerror=alert(1)>`;
    await app.shell.core.client.users.apply({
      connectionId: CONNECTION_IDS.devMaria,
      operations: [
        {
          kind: 'createPrincipal',
          principal: { name: hostile, host: '%', kind: 'role', canLogin: false, attributes: {} },
        },
      ],
    });
    const tab = await openUsers(app);
    await tab.refresh();
    await flushPromises();
    const row = rowOf('evil');
    expect(row?.textContent).toContain('\\u{202E}');
    expect(row?.querySelector('img')).toBeNull();
  });
});

describe('the attributes', () => {
  it('stages an edit as one change, and taking it back unstages it', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    tab.select({ name: 'shop_app' });
    await settle(10);
    const login = one('users.attributes.canLogin');
    login.click();
    await flushPromises();
    expect(tab.changes.value.map((change) => change.op)).toEqual([
      { kind: 'alterPrincipal', name: 'shop_app', patch: { canLogin: false } },
    ]);
    expect(rowOf('shop_app')?.textContent).toContain('Changed');
    expect(one('users.changes.row').textContent).toContain('Change shop_app');
    one('users.attributes.canLogin').click();
    await flushPromises();
    expect(tab.changes.value).toEqual([]);
  });

  it('says what the powerful attributes allow', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    tab.select({ name: 'shop_app' });
    await settle(10);
    const help = (key: string): string | undefined =>
      document.querySelector(`[data-testid="users.attributes.help"][data-key="${key}"]`)?.textContent?.trim();
    expect(help('superuser')).toBe('Skips every permission check on this server.');
    expect(help('replication')).toBe('Can stream a copy of all data, as a replica does.');
    expect(help('createdb')).toBeUndefined();
  });

  it('asks before discarding every staged account change, naming how many', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    tab.select({ name: 'shop_app' });
    await settle(10);
    one('users.attributes.canLogin').click();
    await flushPromises();
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValueOnce(false);
    expect(one('users.changes.discard').textContent?.trim()).toBe('Discard the account change');
    one('users.changes.discard').click();
    await flushPromises();
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ confirmLabel: 'Discard 1 change', destructive: true }),
    );
    expect(tab.changes.value).toHaveLength(1);
    confirm.mockResolvedValueOnce(true);
    one('users.changes.discard').click();
    await flushPromises();
    expect(tab.changes.value).toEqual([]);
  });

  it('offers the membership options the server has: ADMIN, INHERIT and SET on Postgres, ADMIN on MariaDB', async () => {
    app = await mountUsers();
    let tab = await openUsers(app);
    tab.update({ selected: { name: 'shop_ro' }, view: 'membership' });
    await until(() => byTestId('users.membership.row').length > 0);
    expect(
      ['admin', 'inherit', 'set'].map((option) => byTestId(`users.membership.${option}`).length),
    ).toEqual([1, 1, 1]);
    app.unmount();
    disposeUsersTabs();

    app = await mountUsers(CONNECTION_IDS.devMaria);
    await app.shell.core.client.users.apply({
      connectionId: CONNECTION_IDS.devMaria,
      operations: [
        {
          kind: 'createPrincipal',
          principal: { name: 'auditor', kind: 'role', canLogin: false, attributes: {} },
        },
        { kind: 'grantRole', role: { name: 'auditor' }, member: { name: 'shop_app', host: '%' } },
      ],
    });
    tab = await openUsers(app);
    tab.update({ selected: { name: 'shop_app', host: '%' }, view: 'membership' });
    await until(() => byTestId('users.membership.row').length > 0);
    expect(
      ['admin', 'inherit', 'set'].map((option) => byTestId(`users.membership.${option}`).length),
    ).toEqual([1, 0, 0]);
  });

  it('can’t drop or rename the connection’s own account', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    tab.select({ name: 'shop_ro' });
    await settle(10);
    expect(one('users.attributes.drop').hasAttribute('disabled')).toBe(true);
    expect(one('users.attributes.rename').hasAttribute('disabled')).toBe(true);
  });
});
