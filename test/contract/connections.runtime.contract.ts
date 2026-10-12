import { expect } from 'vitest';

import { contract, nextEvent } from './_harness';
import { sqliteConnection } from './_harness/live';

// connections.test/open/close/state (spec 02 §5.4). Owner: WP 1.6. Live cases run on a SQLite connection on both
// targets.

contract('connections.runtime', ({ test }) => {
  test('answers NOT_FOUND for a connection that does not exist', async ({ core }) => {
    await expect(core.connections.open({ id: 'no-such-connection' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(core.connections.state({ id: 'no-such-connection' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(core.connections.close({ id: 'no-such-connection' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  test('marks a call on a saved connection that is not open, so a window can reopen it', async ({
    core,
    target,
  }) => {
    const id = await sqliteConnection(core, target);
    await expect(core.schema.databases({ connectionId: id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      data: { reason: 'notOpen', connectionId: id },
    });
    await core.connections.open({ id });
    await core.connections.close({ id });
    await expect(core.schema.databases({ connectionId: id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      data: { reason: 'notOpen', connectionId: id },
    });
  });

  test('opens a connection, broadcasting its states, and closes it', async ({ core, target }) => {
    const id = await sqliteConnection(core, target);
    expect(await core.connections.state({ id })).toEqual({ state: 'closed', error: null });
    const ready = new Promise<void>((resolve) =>
      core.on('connection.state', (e) => e.connectionId === id && e.state === 'ready' && resolve()),
    );
    const info = await core.connections.open({ id });
    await ready;
    expect(info).toMatchObject({ connectionId: id, engine: 'sqlite' });
    expect(await core.connections.state({ id })).toEqual({ state: 'ready', error: null });
    const closed = nextEvent(core, 'connection.state');
    await core.connections.close({ id });
    expect(await closed).toMatchObject({ connectionId: id, state: 'closed' });
  });

  test('keeps a connection open while another window holds it', async ({ core, openWindow, target }) => {
    const id = await sqliteConnection(core, target);
    const other = openWindow('other');
    await core.connections.open({ id });
    await other.connections.open({ id });
    await core.connections.close({ id });
    expect(await other.connections.state({ id })).toMatchObject({ state: 'ready' });
    await other.connections.close({ id });
    expect(await other.connections.state({ id })).toMatchObject({ state: 'closed' });
  });

  test('tests a draft and reports its steps', async ({ core, target }) => {
    const id = await sqliteConnection(core, target);
    const { connections } = await core.connections.list();
    const sqlite = connections.find((c) => c.id === id);
    if (!sqlite) throw new Error('The fixture needs a SQLite connection');
    const {
      id: _id,
      order: _order,
      storedSecrets: _s,
      createdAt: _c,
      updatedAt: _u,
      lastUsedAt: _l,
      ...draft
    } = sqlite;
    void [_id, _order, _s, _c, _u, _l];
    const result = await core.connections.test({ draft });
    expect(result.ok).toBe(true);
    expect(result.steps.map((s) => s.step)).toEqual(['tcp', 'tls', 'auth', 'ready']);
    expect(result.steps.find((s) => s.step === 'tls')?.status).toBe('skipped');
  });
});
