import { afterEach, describe, expect, it } from 'vitest';

import { click, mountConnections, waitFor, watchRequests, type TestApp } from './helpers';

// WP 5.2 PR 6: the form lists the drivers each time it opens, so a driver installed or removed meanwhile shows.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('the connection draft', () => {
  it('lists drivers each time the form opens', async () => {
    app = await mountConnections();
    const requests = watchRequests(app);
    for (let i = 0; i < 2; i++) {
      await click('connections.welcome.new');
      await waitFor('connections.form.body');
      await click('connections.form.cancel');
    }
    expect(requests.filter((r) => r.method === 'drivers.list')).toHaveLength(2);
  });
});
