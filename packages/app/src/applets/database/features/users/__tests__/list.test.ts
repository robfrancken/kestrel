import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { accessOf } from '../composables/format';
import { disposeUsersTabs } from '../stores/users';
import { byTestId, CONNECTION_IDS, mountUsers, one, openUsers, rowOf, settle, until } from './helpers';
import { inert, off, reasonOf } from '#app/shell/__tests__/tooltip';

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
    expect(rowOf('shop_ro')?.textContent).toContain('· you');
    tab.update({ filter: 'roles' });
    await flushPromises();
    expect(byTestId('users.list.row').every((row) => row.textContent?.includes('Role'))).toBe(true);
    tab.update({ filter: 'all' });
    tab.search.value = 'shop_a';
    await flushPromises();
    expect(
      byTestId('users.list.row').map((row) => row.querySelector('[translate="no"]')?.textContent?.trim()),
    ).toEqual(['shop_app']);
  });

  it('marks the selected account with the selection bar, not a fill, so its text keeps its contrast', async () => {
    app = await mountUsers();
    await openUsers(app);
    rowOf('shop_app')?.click();
    await flushPromises();
    const row = rowOf('shop_app');
    expect(row?.getAttribute('aria-selected')).toBe('true');
    expect(row?.className).toContain('var(--selection-bar)');
    expect(row?.className).not.toMatch(/(^|\s)bg-/);
    // UI-27 (board NebUsers): each account leads with a user tile, the selected one's in the database accent.
    expect(row?.querySelector('[data-slot="icon-tile"]')?.getAttribute('data-applet')).toBe('database');
    expect(rowOf('shop_ro')?.querySelector('[data-slot="icon-tile"]')?.getAttribute('data-tone')).toBe(
      'neutral',
    );
    // The detail leads with the account's tile and its facts as chips.
    const detail = document.querySelector('[data-testid="users.detail"]');
    expect(detail?.querySelector('[data-slot="icon-tile"]')).not.toBeNull();
    expect(
      detail?.querySelectorAll('[data-testid="users.detail.words"] [data-slot="chip"]').length,
    ).toBeGreaterThan(0);
  });

  it("badges each account with its access in one word, from the database's grants (UI-27, board NebUsers)", async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    await until(() => tab.grants.value !== null);
    await flushPromises();
    const WORDS = {
      owner: 'Owner',
      schema: 'Schema',
      readWrite: 'Read & write',
      readOnly: 'Read only',
    } as const;
    let badged = 0;
    for (const principal of tab.visible.value) {
      const access = accessOf(principal, tab.grants.value);
      const badge = rowOf(principal.name)
        ?.querySelector('[data-testid="users.list.access"]')
        ?.textContent?.trim();
      expect(badge, principal.name).toBe(access ? WORDS[access] : undefined);
      if (access) badged++;
    }
    expect(badged).toBeGreaterThan(0);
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

  it('can’t drop or rename the connection’s own account, and says why', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    tab.select({ name: 'shop_ro' });
    await settle(10);
    expect(inert('users.attributes.drop')).toBe(true);
    expect(inert('users.attributes.rename')).toBe(true);
    expect(one('users.attributes.disabledReason').textContent?.trim()).toBe(
      "This is the account this connection signs in as, so it can't be renamed or dropped",
    );
    tab.select({ name: 'shop_app' });
    await settle(10);
    expect(byTestId('users.attributes.disabledReason')).toEqual([]);
    expect(inert('users.attributes.drop')).toBe(false);
  });

  it('shows Review N changes as the main button once a change is staged (UI-15)', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    expect(byTestId('users.toolbar.review')).toEqual([]);
    tab.select({ name: 'shop_app' });
    await settle(10);
    one('users.attributes.canLogin').click();
    await flushPromises();
    expect(reasonOf('users.toolbar.review')).toBeNull();
    expect(inert('users.toolbar.review')).toBe(false);
    expect(one('users.toolbar.review').textContent).toContain('Review 1 change');
  });

  it('says why Add role and Add setting are disabled until there is something to add', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    tab.update({ selected: { name: 'shop_ro' }, view: 'membership' });
    await until(() => byTestId('users.membership.role').length > 0);
    expect(one('users.membership.add.reason').textContent?.trim()).toBe('Choose a role first');
    const role = one('users.membership.role') as HTMLSelectElement;
    role.value = role.options[1]?.value ?? '';
    role.dispatchEvent(new Event('change'));
    await flushPromises();
    expect(byTestId('users.membership.add.reason')).toEqual([]);
    expect(inert('users.membership.add')).toBe(false);

    tab.update({ view: 'settings' });
    await until(() => byTestId('users.settings.newParameter').length > 0);
    const reason = (): string | undefined => byTestId('users.settings.add.reason')[0]?.textContent?.trim();
    expect(reason()).toBe('Type a setting name first');
    const parameter = one('users.settings.newParameter') as HTMLInputElement;
    parameter.value = '1x';
    parameter.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(reason()).toBe(
      'Use a setting name of letters, digits, dots and underscores, not starting with a digit',
    );
    parameter.value = 'work_mem';
    parameter.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(reason()).toBeUndefined();
  });

  it('says why a new account can’t be added yet', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    tab.dialog.value = 'newRole';
    await until(() => byTestId('users.new.name').length > 0);
    expect(one('users.new.disabledReason').textContent?.trim()).toBe('Type a name first');
    const name = one('users.new.name') as HTMLInputElement;
    name.value = 'x'.repeat(129);
    name.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(one('users.new.disabledReason').textContent?.trim()).toBe('Use a name of at most 128 characters');
    name.value = 'auditor';
    name.dispatchEvent(new Event('input'));
    await flushPromises();
    expect(byTestId('users.new.disabledReason')).toEqual([]);
    expect(off('users.new.create')).toBe(false);
  });
});
