import { afterEach, describe, expect, it } from 'vitest';

import { silentLogger } from '#core/server/logger';
import { startCore, type CoreHandle } from '#core/start';
import { createMemoryStore } from '#core/store/memory';
import { syncCleanup, syncOf } from '#core/sync';
import { connection } from '../store/fixtures';

// WP 5.20 PR 6: the core's sync service, off until configured, and the cleanup sync's writes do as the connection
// handlers do: a synced deletion drops the connection's Project links and tells the windows (review of #508, item 4).

const paths = { dataDir: '/nowhere/data', tempDir: '/nowhere/tmp', logsDir: '/nowhere/logs' };
const handles: CoreHandle[] = [];
afterEach(() => {
  for (const handle of handles.splice(0)) handle.close();
});

function start(): CoreHandle {
  const handle = startCore({ parentPort: null, paths, store: createMemoryStore(), logger: silentLogger });
  handles.push(handle);
  return handle;
}

describe('the core’s sync service', () => {
  it('is one per core, and off until configured', () => {
    const { services } = start();
    expect(syncOf(services)).toBe(syncOf(services));
    expect(syncOf(services).status()).toMatchObject({ state: 'off', target: null });
  });

  it('a synced deletion of a connection drops its Project links; other kinds touch none', async () => {
    const { services } = start();
    const environments = [{ key: 'local', name: 'Local', tag: 'development' }];
    const project = services.store.projects.insert({
      rootPath: '/projects/shop',
      data: {
        name: 'shop',
        color: null,
        environments,
        detected: {},
        lastGoodFile: { version: 1, environments },
      },
    } as never);
    const link = {
      projectId: project.id,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: 'c1',
    };
    services.store.connections.save(connection('c1'));
    services.store.projectLinks.add(link);
    const events: unknown[] = [];
    const broadcast = services.events.broadcast.bind(services.events);
    services.events.broadcast = (event, payload) => {
      events.push({ event, payload });
      broadcast(event, payload);
    };
    const cleanup = syncCleanup(services);
    services.store.connections.delete('c1');
    await cleanup.onDeleted('group', 'c1');
    expect(services.store.projectLinks.forTarget('database', 'connection', 'c1')).toHaveLength(1);
    await cleanup.onDeleted('connection', 'c1');
    expect(services.store.projectLinks.forTarget('database', 'connection', 'c1')).toEqual([]);
    expect(events).toContainEqual({
      event: 'projects.changed',
      payload: { projectId: project.id, reason: 'links' },
    });
    // An endpoint change only ends egress rules: nothing open, nothing to end.
    expect(() => cleanup.onEndpointChanged('c1')).not.toThrow();
  });
});
