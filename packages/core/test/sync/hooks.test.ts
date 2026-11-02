import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { GuardInput } from '#core/sync/engine';
import { connectionsAdapter } from '#core/sync/entities/connections';
import { encodeFile, type SyncEnvelope } from '#core/sync/format';
import { clock, connection, id, machine, sharedFolder } from './harness';

// Review of #508 items 1, 2 and 4: the engine's hooks for PR 5 (holds and secrets) and PR 6 (the handlers' cleanup),
// which their lanes can't add to engine.ts.

afterEach(() => vi.restoreAllMocks());

const SEALED = { dbPassword: 'sealed:aaaa' };

type Root = ReturnType<typeof sharedFolder>;
const fileOf = (root: Root, entityId: string): string =>
  path.join(root.path, 'connections', `${entityId}.json`);
const readEnvelope = (root: Root, entityId: string): SyncEnvelope =>
  JSON.parse(readFileSync(fileOf(root, entityId), 'utf8')) as SyncEnvelope;
/** Another computer's version of a connection in the folder, with a sealed secrets block. */
function sealIn(root: Root, entityId: string): void {
  const envelope = readEnvelope(root, entityId);
  clock.tick();
  writeFileSync(
    fileOf(root, entityId),
    encodeFile({
      ...envelope,
      modifiedAt: clock.now.toISOString(),
      by: { machine: 'machine-c', label: 'c' },
      data: { ...(envelope.data as object), name: 'from c' },
      secrets: SEALED,
    }),
  );
}

describe('a held new entity', () => {
  it('stays held, run after run: its file and the source computer’s entity survive', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = machine('b', root, { guard: () => ['runsCode'] });
    a.store.connections.save(connection(id(1), { name: 'prod' }));
    await a.run();
    clock.tick();
    expect(await b.run()).toMatchObject({ held: 1, exported: 0 });
    clock.tick();
    expect(await b.run()).toMatchObject({ held: 1, exported: 0 });
    expect(b.store.sync.items.list().map((i) => i.type)).toEqual(['held']);
    expect(readEnvelope(root, id(1)).data).toMatchObject({ name: 'prod' });
    clock.tick();
    await a.run();
    expect(a.store.connections.get(id(1))?.name).toBe('prod');
  });
});

describe('the guard', () => {
  it('is told how many of the kind the run deletes, of how many here, small kinds included', async () => {
    const root = sharedFolder();
    const seen: GuardInput[] = [];
    const a = machine('a', root);
    const b = machine('b', root, { guard: (input) => (seen.push(input), []) });
    a.store.connections.save(connection(id(1)));
    a.store.connections.save(connection(id(2)));
    a.store.groups.save({ id: id(10), name: 'Shop', parentId: null, order: 0, collapsed: false });
    await a.run();
    await b.run();
    seen.length = 0;
    clock.tick();
    a.store.connections.delete(id(1));
    a.store.groups.delete(id(10), null);
    await a.run();
    clock.tick();
    await b.run();
    const of = (kind: string) => seen.find((s) => s.kind === kind)?.deletions;
    expect(of('connection')).toEqual({ count: 1, of: 2 });
    expect(of('group')).toEqual({ count: 1, of: 1 });
  });

  it('gets the incoming sealed secrets, and adapter.apply gets them too', async () => {
    const root = sharedFolder();
    const seen: GuardInput[] = [];
    const a = machine('a', root);
    const b = machine('b', root, { guard: (input) => (seen.push(input), []) });
    a.store.connections.save(connection(id(1)));
    await a.run();
    await b.run();
    sealIn(root, id(1));
    const apply = vi.spyOn(connectionsAdapter, 'apply');
    clock.tick();
    expect(await b.run()).toMatchObject({ imported: 1 });
    expect(seen.at(-1)?.secrets).toEqual(SEALED);
    expect(apply).toHaveBeenCalledWith(expect.anything(), id(1), expect.anything(), SEALED);
  });
});

describe('sealed secrets on export', () => {
  async function seeded(options: Parameters<typeof machine>[2] = {}) {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = machine('b', root, options);
    a.store.connections.save(connection(id(1)));
    await a.run();
    await b.run();
    sealIn(root, id(1));
    clock.tick();
    await b.run();
    return { root, b };
  }

  it("carries the folder's block over when the endpoint is unchanged", async () => {
    const { root, b } = await seeded();
    clock.tick();
    b.store.connections.save({ ...b.store.connections.get(id(1))!, name: 'renamed on b' });
    expect(await b.run()).toMatchObject({ exported: 1 });
    expect(readEnvelope(root, id(1))).toMatchObject({ data: { name: 'renamed on b' }, secrets: SEALED });
  });

  it('drops it when the endpoint changed', async () => {
    const { root, b } = await seeded();
    clock.tick();
    b.store.connections.save({ ...b.store.connections.get(id(1))!, host: 'other.example.com' });
    await b.run();
    expect(readEnvelope(root, id(1)).secrets).toBeUndefined();
  });

  it('writes what sealSecrets gives, from the carried block', async () => {
    const sealSecrets = vi.fn(() => ({ dbPassword: 'sealed:bbbb' }));
    const { root, b } = await seeded({ sealSecrets });
    clock.tick();
    b.store.connections.save({ ...b.store.connections.get(id(1))!, name: 'renamed on b' });
    await b.run();
    expect(sealSecrets).toHaveBeenLastCalledWith('connection', id(1), expect.anything(), SEALED);
    expect(readEnvelope(root, id(1)).secrets).toEqual({ dbPassword: 'sealed:bbbb' });
  });
});

describe('a held version', () => {
  it('keeps the whole envelope, so Apply as it arrived passes its secrets on', async () => {
    const root = sharedFolder();
    let hold = false;
    const a = machine('a', root);
    const b = machine('b', root, { guard: () => (hold ? ['endpointWithSecret'] : []) });
    a.store.connections.save(connection(id(1)));
    await a.run();
    await b.run();
    sealIn(root, id(1));
    hold = true;
    clock.tick();
    expect(await b.run()).toMatchObject({ held: 1 });
    const [item] = b.store.sync.items.list();
    expect((JSON.parse(item!.data) as { other: { envelope: SyncEnvelope } }).other.envelope).toMatchObject({
      secrets: SEALED,
      data: { name: 'from c' },
    });
    const apply = vi.spyOn(connectionsAdapter, 'apply');
    await b.resolve([item!.id], 'remote');
    expect(apply).toHaveBeenCalledWith(expect.anything(), id(1), expect.anything(), SEALED);
    expect(b.store.connections.get(id(1))?.name).toBe('from c');
  });
});

describe("the handlers' cleanup", () => {
  it('a synced endpoint change calls onEndpointChanged; a rename does not', async () => {
    const root = sharedFolder();
    const onEndpointChanged = vi.fn();
    const a = machine('a', root);
    const b = machine('b', root, { onEndpointChanged });
    a.store.connections.save(connection(id(1)));
    await a.run();
    await b.run();
    clock.tick();
    a.store.connections.save({ ...a.store.connections.get(id(1))!, name: 'renamed' });
    await a.run();
    clock.tick();
    await b.run();
    expect(onEndpointChanged).not.toHaveBeenCalled();
    clock.tick();
    a.store.connections.save({ ...a.store.connections.get(id(1))!, port: 6543 });
    await a.run();
    clock.tick();
    await b.run();
    expect(onEndpointChanged).toHaveBeenCalledExactlyOnceWith(id(1));
  });

  it('a synced deletion, and a removal the user applies, call onDeleted', async () => {
    const root = sharedFolder();
    const onDeleted = vi.fn();
    let hold = false;
    const a = machine('a', root);
    const b = machine('b', root, { onDeleted, guard: () => (hold ? ['bulkDelete'] : []) });
    a.store.connections.save(connection(id(1)));
    a.store.connections.save(connection(id(2)));
    await a.run();
    await b.run();
    clock.tick();
    a.store.connections.delete(id(1));
    await a.run();
    clock.tick();
    await b.run();
    expect(onDeleted).toHaveBeenCalledExactlyOnceWith('connection', id(1));
    clock.tick();
    a.store.connections.delete(id(2));
    await a.run();
    hold = true;
    clock.tick();
    expect(await b.run()).toMatchObject({ held: 1 });
    expect(b.store.connections.get(id(2))).not.toBeNull();
    await b.resolve([b.store.sync.items.list()[0]!.id], 'remote');
    expect(b.store.connections.get(id(2))).toBeNull();
    expect(onDeleted).toHaveBeenLastCalledWith('connection', id(2));
  });
});
