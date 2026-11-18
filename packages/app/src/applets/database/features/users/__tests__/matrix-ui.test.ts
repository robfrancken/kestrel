import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { disposeUsersTabs } from '../stores/users';
import { byTestId, mountUsers, openUsers, settle, until } from './helpers';

// The privileges matrix in the tab (WP 5.11 plan §2.9): cells say their state, a click or Space stages and unstages,
// Shift+arrows then Space grants a selection, and opening it on an object shows that object by account.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  disposeUsersTabs();
  vi.restoreAllMocks();
});

const cell = (object: string, privilege: string): HTMLElement | undefined =>
  byTestId('users.matrix.cell').find(
    (found) =>
      found.dataset['privilege'] === privilege && (found.dataset['object'] ?? '').includes(`"${object}"`),
  );

describe('the privileges matrix', () => {
  it('shows a grant, and a click stages its revoke and a second click takes it back', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    tab.update({ selected: { name: 'readers' }, view: 'privileges' });
    await until(() => cell('customers', 'SELECT') !== undefined);
    expect(cell('customers', 'SELECT')?.dataset['state']).toBe('granted');
    cell('customers', 'SELECT')?.click();
    await flushPromises();
    expect(cell('customers', 'SELECT')?.dataset['state']).toBe('stagedRevoke');
    expect(tab.changes.value.map((change) => change.op.kind)).toEqual(['revoke']);
    cell('customers', 'SELECT')?.click();
    await flushPromises();
    expect(tab.changes.value).toEqual([]);
  });

  it('grants a selection with Shift+arrows and Space', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    tab.update({ selected: { name: 'shop_app' }, view: 'privileges' });
    await until(() => byTestId('users.matrix.grid').length > 0);
    const grid = byTestId('users.matrix.grid')[0]!;
    grid.focus();
    grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
    grid.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    await flushPromises();
    expect(tab.changes.value.map((change) => change.op.kind)).toEqual(['grant', 'grant']);
  });

  it('says each cell’s state in words', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    tab.update({ selected: { name: 'shop_ro' }, view: 'privileges' });
    await until(() => cell('customers', 'SELECT') !== undefined);
    expect(cell('customers', 'SELECT')?.getAttribute('aria-label')).toBe('SELECT: Through readers');
    expect(cell('customers', 'DELETE')?.getAttribute('aria-label')).toBe('DELETE: Not granted');
  });

  it('asks before switching database with grants staged in this one, and stays when told to', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    tab.update({ selected: { name: 'shop_app' }, view: 'privileges' });
    await until(() => cell('customers', 'SELECT') !== undefined);
    cell('customers', 'SELECT')?.click();
    await flushPromises();
    const other = tab.databases.value.find((name) => name !== 'shop');
    if (!other) throw new Error('expected a second database');
    const asked = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValue(false);
    const select = byTestId('users.matrix.database')[0] as HTMLSelectElement;
    select.value = other;
    select.dispatchEvent(new Event('change'));
    await settle(20);
    expect(asked).toHaveBeenCalledWith(expect.objectContaining({ title: 'Changes for another database' }));
    expect(tab.payload.value.database).toBe('shop');
  });

  it('shows an object by account when opened on it', async () => {
    app = await mountUsers();
    const tab = await openUsers(app, {
      object: {
        connectionId: app.shell.context.get('connection.id') ?? '',
        database: 'shop',
        schema: 'public',
        name: 'orders',
        kind: 'table',
      },
    });
    await until(() => byTestId('users.matrix.rowHeader').length > 0);
    await settle(10);
    expect(tab.payload.value.mode).toBe('byObject');
    expect(byTestId('users.matrix.rowHeader').map((header) => header.textContent?.trim())).toContain(
      'readers',
    );
    expect(cell('readers', 'SELECT')?.dataset['state']).toBe('granted');
  });
});
