import { describe, expect, it } from 'vitest';

import { useContextCore } from './context-fixtures';

// Each connection's AI opt-in (WP 5.16 PR 3, plan §3.3.1, AI-4): held by the core, typed for a protected connection,
// confirmed again when one becomes protected, and said to every window as ai.changed.

const f = useContextCore();

describe('ai.access', () => {
  it('opts a connection in and out, and says so to every window', async () => {
    const id = await f.connection({}, false);
    const changes: unknown[] = [];
    f.app.on('ai.changed', (status) => changes.push(status));
    await expect(f.app.ai.access.set({ connectionId: id, enabled: true })).resolves.toMatchObject({
      connectionId: id,
      needsConfirm: false,
    });
    await expect(f.app.ai.access.list()).resolves.toMatchObject([{ connectionId: id }]);
    await expect(f.app.ai.access.set({ connectionId: id, enabled: false })).resolves.toBeNull();
    await expect(f.app.ai.access.list()).resolves.toEqual([]);
    expect(changes).toHaveLength(2);
  });

  it('a protected connection needs its name typed, checked by the core', async () => {
    const id = await f.connection({ environment: 'production', name: 'Billing' }, false);
    for (const confirmName of [undefined, 'billing', 'Billing '])
      await expect(
        f.app.ai.access.set({
          connectionId: id,
          enabled: true,
          ...(confirmName === undefined ? {} : { confirmName }),
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'nameMismatch' } });
    await expect(f.app.ai.access.list()).resolves.toEqual([]);
    await expect(
      f.app.ai.access.set({ connectionId: id, enabled: true, confirmName: 'Billing' }),
    ).resolves.toMatchObject({ needsConfirm: false });
  });

  it('a connection that becomes protected after its opt-in needs confirming again', async () => {
    const id = await f.connection({ name: 'Billing' });
    f.core.services.store.connections.save({
      ...f.core.services.store.connections.get(id)!,
      environment: 'staging',
    });
    await expect(f.app.ai.access.list()).resolves.toMatchObject([{ connectionId: id, needsConfirm: true }]);
    await f.app.ai.access.set({ connectionId: id, enabled: true, confirmName: 'Billing' });
    await expect(f.app.ai.access.list()).resolves.toMatchObject([{ connectionId: id, needsConfirm: false }]);
  });

  it('an unknown connection is NOT_FOUND', async () => {
    await expect(f.app.ai.access.set({ connectionId: 'nope', enabled: true })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
