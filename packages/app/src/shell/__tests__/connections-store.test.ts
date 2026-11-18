import type { ConnectionDraft } from '@suite/contracts';
import { createMockCore } from '@suite/mock-core';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useConnectionsStore } from '../stores/connections';

// WP 5.20 plan PR 3: another window, an import or sync changes connections or groups; this window hears
// connections.changed and reloads its list, until it stops listening.

const draft: ConnectionDraft = {
  name: 'from elsewhere',
  engine: 'postgres',
  groupId: null,
  color: null,
  environment: 'development',
  safeMode: 'default',
  host: 'localhost',
  port: 5432,
  socketPath: null,
  database: 'app',
  user: 'me',
  file: null,
  ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: {},
  secretPolicy: {},
};

const mock = createMockCore({ validateResults: true });
afterEach(() => mock.close());

describe('the connections store', () => {
  it('the connections store reloads on connections.changed', async () => {
    setActivePinia(createPinia());
    const here = mock.createClient({ windowId: 'here' });
    const elsewhere = mock.createClient({ windowId: 'elsewhere' });
    const store = useConnectionsStore();
    await store.refresh(here);
    const stop = store.listen(here);
    const before = store.connections.length;
    const saved = await elsewhere.connections.save({ draft });
    await vi.waitFor(() => expect(store.connections.map((c) => c.id)).toContain(saved.id));
    expect(store.connections).toHaveLength(before + 1);
    stop();
    await elsewhere.connections.delete({ id: saved.id });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.connections.map((c) => c.id)).toContain(saved.id);
  });

  // Review of #496, item 4.
  it('a refresh that started before an upsert does not undo it', async () => {
    setActivePinia(createPinia());
    const here = mock.createClient({ windowId: 'here' });
    const store = useConnectionsStore();
    await store.refresh(here);
    let release: (() => void) | null = null;
    const slow = {
      ...here,
      connections: {
        ...here.connections,
        list: async () => {
          const list = await here.connections.list();
          await new Promise<void>((resolve) => (release = resolve));
          return list;
        },
      },
    } as typeof here;
    const stale = store.refresh(slow);
    await vi.waitFor(() => expect(release).not.toBeNull());
    const saved = await here.connections.save({ draft });
    store.upsert(saved);
    release!();
    await stale;
    expect(store.connections.map((c) => c.id)).toContain(saved.id);
  });
});
