import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { disposeUsersTabs } from '../stores/users';
import { CONNECTION_IDS, mountUsers, openUsers } from './helpers';

// The feature (WP 5.11 plan §2.9): one Users & roles tab per connection, shown only where the driver lists accounts,
// and its keys bound only on that tab.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  disposeUsersTabs();
  vi.restoreAllMocks();
});

describe('users.open', () => {
  it('opens one tab per connection, and focuses it when asked again', async () => {
    app = await mountUsers();
    const first = await openUsers(app);
    const second = await openUsers(app);
    expect(second.tabId).toBe(first.tabId);
    expect(app.shell.tabs.find((tab) => tab.type === 'users')?.connectionId).toBe(CONNECTION_IDS.prodEu);
  });

  it('is offered only where the driver lists accounts', async () => {
    app = await mountUsers(CONNECTION_IDS.localSqlite);
    expect(app.shell.commands.enabled('users.open')).toBe(false);
  });

  it('binds refresh and review only on its own tab', async () => {
    app = await mountUsers();
    expect(app.shell.commands.enabled('users.refresh')).toBe(false);
    await openUsers(app);
    expect(app.shell.commands.enabled('users.refresh')).toBe(true);
    expect(app.shell.commands.enabled('users.review')).toBe(true);
  });
});
