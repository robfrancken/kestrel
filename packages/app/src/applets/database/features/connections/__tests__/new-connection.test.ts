import { afterEach, describe, expect, it } from 'vitest';

import { useConnectionsUiStore } from '../stores/ui';
import { mountConnections, settle, watchRequests, type TestApp } from './helpers';

// The hand-off database.newConnection (server observability, contract 2.64.0): the monitor applet's "Add a connection"
// where none is linked. It opens the empty form, and nothing else.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('database.newConnection, a hand-off', () => {
  it('opens the empty new-connection form, and saves nothing', async () => {
    app = await mountConnections();
    const requests = watchRequests(app);
    await app.shell.commands.execute('database.newConnection', { payload: {} });
    await settle();
    expect(useConnectionsUiStore().form).toEqual({ connectionId: null, groupId: null });
    expect(requests.map((r) => r.method)).not.toContain('connections.create');
    await expect(
      app.shell.commands.execute('database.newConnection', { payload: { name: 'prod' } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
