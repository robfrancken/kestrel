import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { folderTransport, type Transport } from '#core/sync/transport';
import { clock, connection, id, machine, sharedFolder } from './harness';

// WP 5.20 PR 6: a run covers only the kinds of the scopes configured, and one file that fails to write is skipped with
// a reason rather than stalling the run (briefs/sync-plan.md, "For PR 6").

describe('scopes', () => {
  it('a kind outside the scopes is neither written nor read', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = machine('b', root, { kinds: new Set(['setting']) });
    a.store.connections.save(connection(id(1), { name: 'prod' }));
    b.store.connections.save(connection(id(2), { name: 'local only' }));
    b.store.settings.set('editor.fontSize', 15);
    await a.run();
    clock.tick();
    expect(await b.run()).toMatchObject({ imported: 0, exported: 1 });
    expect(b.store.connections.list().map((c) => c.name)).toEqual(['local only']);
    expect(readdirSync(path.join(root.path, 'connections'))).toEqual([`${id(1)}.json`]);
    expect(b.store.sync.entities.all().map((e) => e.kind)).toEqual(['setting']);
  });
});

describe('a file that fails to write', () => {
  it('is skipped with a reason; the others are written and their bases move', async () => {
    const root = sharedFolder();
    const real = folderTransport(root, () => null);
    const failing: Transport = {
      ...real,
      async write(exports, removals, signal) {
        const result = await real.write(
          exports.filter((e) => e.id !== id(1)),
          removals,
          signal,
        );
        return { failed: [...result.failed, { kind: 'connection', id: id(1), reason: 'IO_ERROR' }] };
      },
    };
    const a = machine('a', root, {}, failing);
    a.store.connections.save(connection(id(1), { name: 'one' }));
    a.store.connections.save(connection(id(2), { name: 'two' }));
    expect(await a.run()).toMatchObject({ exported: 1, skipped: 1, unwritten: 1 });
    expect(existsSync(path.join(root.path, 'connections', `${id(2)}.json`))).toBe(true);
    expect(a.store.sync.entities.get('connection', id(1))).toBeNull();
    expect(a.store.sync.entities.get('connection', id(2))).not.toBeNull();
    expect(a.warnings).toContainEqual([
      'A sync file was not written',
      { kind: 'connection', id: id(1), reason: 'IO_ERROR' },
    ]);
  });

  it("folderTransport reports a file it can't write and writes the rest", async () => {
    const root = sharedFolder();
    const transport = folderTransport(root, () => null);
    const envelope = (n: number, data: object) => ({
      version: 1 as const,
      kind: 'group' as const,
      id: id(n),
      modifiedAt: clock.now.toISOString(),
      by: { machine: 'm', label: 'a' },
      data,
    });
    const { failed } = await transport.write(
      [envelope(1, { name: 'g', parentId: null, order: 0, createdAt: 'x' }), envelope(2, { name: 'ok' })],
      [],
    );
    expect(failed).toEqual([{ kind: 'group', id: id(1), reason: 'INVALID_INPUT' }]);
    expect(readdirSync(path.join(root.path, 'groups'))).toEqual([`${id(2)}.json`]);
  });
});
