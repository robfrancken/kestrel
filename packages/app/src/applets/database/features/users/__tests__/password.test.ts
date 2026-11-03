import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { disposeUsersTabs } from '../stores/users';
import { byTestId, mountUsers, one, openUsers, settle, until } from './helpers';

// The password dialog (WP 5.11 plan §2.6): the two fields must match, Generate fills both with 24 characters, and
// the fields are empty each time it opens.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  disposeUsersTabs();
  vi.restoreAllMocks();
});

const field = (id: string): HTMLInputElement => one(id) as HTMLInputElement;
function type(id: string, text: string): void {
  field(id).value = text;
  field(id).dispatchEvent(new Event('input'));
}

async function openDialog(): Promise<void> {
  one('users.attributes.setPassword').click();
  await until(() => byTestId('users.password.value').length > 0);
}

describe('the password dialog', () => {
  it('saves only when the two fields match', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    tab.select({ name: 'shop_app' });
    await settle(10);
    await openDialog();
    type('users.password.value', 'first-try');
    type('users.password.confirm', 'first-tri');
    await flushPromises();
    expect(one('users.password.save').hasAttribute('disabled')).toBe(true);
    expect(document.body.textContent).toContain("The passwords don't match.");
    type('users.password.confirm', 'first-try');
    await flushPromises();
    expect(one('users.password.save').hasAttribute('disabled')).toBe(false);
  });

  it('says why Copy and Set password are disabled, and what is missing next', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    tab.select({ name: 'shop_app' });
    await settle(10);
    await openDialog();
    const reason = (): string | undefined =>
      byTestId('users.password.disabledReason')[0]?.textContent?.trim();
    expect(reason()).toBe('Type or generate a password first');
    expect(one('users.password.copy.reason').getAttribute('title')).toBe('Type or generate a password first');
    type('users.password.value', 'first-try');
    await flushPromises();
    expect(reason()).toBe('Type the password again to confirm it');
    expect(one('users.password.copy.reason').hasAttribute('title')).toBe(false);
    type('users.password.confirm', 'first-try');
    await flushPromises();
    expect(reason()).toBeUndefined();
  });

  it('generates 24 characters into both fields, and opens empty the next time', async () => {
    app = await mountUsers();
    const tab = await openUsers(app);
    tab.select({ name: 'shop_app' });
    await settle(10);
    await openDialog();
    one('users.password.generate').click();
    await flushPromises();
    expect(field('users.password.value').value).toMatch(/^[A-Za-z0-9]{24}$/);
    expect(field('users.password.confirm').value).toBe(field('users.password.value').value);
    one('users.password.cancel').click();
    await until(() => byTestId('users.password.value').length === 0);
    await openDialog();
    expect(field('users.password.value').value).toBe('');
    expect(field('users.password.confirm').value).toBe('');
    expect(tab.box.size).toBe(0);
  });
});
