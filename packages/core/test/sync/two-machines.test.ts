import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { encodeFile } from '#core/sync/format';
import { clock, connection, id, machine, sharedFolder } from './harness';

// WP 5.20 acceptance 1 (plan §3.5, PR 4): two computers, each with its own data folder, sync through one folder and
// converge; conflicts keep the winner and list the loser; a cloud client's late overwrite is a conflict ours wins
// (briefs/sync-plan.md change 7).

const names = (m: ReturnType<typeof machine>) =>
  m.store.connections
    .list()
    .map((c) => c.name)
    .sort();

describe('two computers through one folder', () => {
  it('converge after edits on both sides', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = machine('b', root);
    a.store.connections.save(connection(id(1), { name: 'prod' }));
    a.store.groups.save({ id: id(10), name: 'Shop', parentId: null, order: 0, collapsed: true });
    await a.run();
    clock.tick();
    expect(await b.run()).toMatchObject({ imported: 2 });
    expect(names(b)).toEqual(['prod']);
    // A group's collapsed state is this computer's own.
    expect(b.store.groups.list()[0]).toMatchObject({ name: 'Shop', collapsed: false });

    b.store.connections.save(connection(id(2), { name: 'staging' }));
    b.store.savedQueries.saveFolder({ id: id(20), name: 'Reports', parentId: null, order: 0 });
    b.store.savedQueries.save({
      id: id(21),
      name: 'Top',
      sql: 'SELECT 1',
      folderId: id(20),
      connectionId: id(1),
      order: 0,
      createdAt: clock.now.toISOString(),
      updatedAt: clock.now.toISOString(),
    });
    b.store.settings.set('grid.fontSize', 14);
    clock.tick();
    await b.run();
    clock.tick();
    await a.run();
    expect(names(a)).toEqual(['prod', 'staging']);
    expect(a.store.savedQueries.list().queries.map((q) => q.name)).toEqual(['Top']);
    expect(a.store.settings.get()['grid.fontSize']).toBe(14);
    expect(a.events.some((e) => e.event === 'settings.changed')).toBe(true);
    // Nothing left to do on either side.
    clock.tick();
    expect(await a.run()).toMatchObject({ imported: 0, exported: 0, conflicts: 0 });
    expect(await b.run()).toMatchObject({ imported: 0, exported: 0, conflicts: 0 });
  });

  it('the same connection edited on both sides gives one conflict on the computer that saw both', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = machine('b', root);
    a.store.connections.save(connection(id(1), { name: 'prod' }));
    await a.run();
    await b.run();
    clock.tick();
    a.store.connections.save({ ...a.store.connections.get(id(1))!, name: 'prod-a' });
    clock.tick();
    b.store.connections.save({ ...b.store.connections.get(id(1))!, name: 'prod-b' });
    await a.run();
    clock.tick();
    expect(await b.run()).toMatchObject({ conflicts: 1 });
    // B's edit is later, so it wins; A's is listed.
    expect(b.store.connections.get(id(1))?.name).toBe('prod-b');
    expect(b.store.sync.items.list()).toHaveLength(1);
    clock.tick();
    expect(await a.run()).toMatchObject({ imported: 1, conflicts: 0 });
    expect(a.store.connections.get(id(1))?.name).toBe('prod-b');
  });

  // briefs/sync-plan.md change 2: a file without this computer's secrets (no secrets block) never deletes them.
  it('an imported version never deletes a stored secret', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = machine('b', root);
    a.store.connections.save(connection(id(1), { name: 'prod' }));
    await a.run();
    await b.run();
    b.store.secrets.set(id(1), 'dbPassword', { ciphertext: 'sealed-by-b', backend: 'keychain' });
    clock.tick();
    a.store.connections.save({ ...a.store.connections.get(id(1))!, name: 'prod-renamed' });
    await a.run();
    clock.tick();
    expect(await b.run()).toMatchObject({ imported: 1 });
    expect(b.store.connections.get(id(1))).toMatchObject({
      name: 'prod-renamed',
      storedSecrets: ['dbPassword'],
    });
    expect(b.store.secrets.get(id(1), 'dbPassword')).toEqual({
      ciphertext: 'sealed-by-b',
      backend: 'keychain',
    });
  });

  it('a delete on one and an edit on the other keeps the edit and lists it', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = machine('b', root);
    a.store.connections.save(connection(id(1), { name: 'prod' }));
    await a.run();
    await b.run();
    clock.tick();
    a.store.connections.delete(id(1));
    b.store.connections.save({ ...b.store.connections.get(id(1))!, name: 'prod-edited' });
    await a.run();
    clock.tick();
    expect(await b.run()).toMatchObject({ conflicts: 1 });
    expect(b.store.connections.get(id(1))?.name).toBe('prod-edited');
    clock.tick();
    await a.run();
    expect(a.store.connections.get(id(1))?.name).toBe('prod-edited');
  });

  it("'Use the other version' brings the loser back on both after one more run each", async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = machine('b', root);
    a.store.connections.save(connection(id(1), { name: 'prod' }));
    await a.run();
    await b.run();
    clock.tick();
    a.store.connections.save({ ...a.store.connections.get(id(1))!, name: 'from-a' });
    clock.tick();
    b.store.connections.save({ ...b.store.connections.get(id(1))!, name: 'from-b' });
    await a.run();
    clock.tick();
    await b.run();
    const [item] = b.store.sync.items.list();
    await b.resolve([item!.id], 'remote');
    expect(b.store.connections.get(id(1))?.name).toBe('from-a');
    expect(b.store.sync.items.list()).toEqual([]);
    clock.tick();
    await b.run();
    clock.tick();
    await a.run();
    expect(a.store.connections.get(id(1))?.name).toBe('from-a');
    expect(b.store.connections.get(id(1))?.name).toBe('from-a');
  });

  it('group cycles from the folder are refused; a dangling groupId survives', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = machine('b', root);
    b.store.groups.save({ id: id(10), name: 'Parent', parentId: null, order: 0, collapsed: false });
    b.store.groups.save({ id: id(11), name: 'Child', parentId: id(10), order: 0, collapsed: false });
    await b.run();
    await a.run();
    // A file that makes Parent a child of Child: a cycle.
    const file = path.join(root.path, 'groups', `${id(10)}.json`);
    const envelope = JSON.parse(readFileSync(file, 'utf8')) as {
      data: { parentId: string | null };
      modifiedAt: string;
    };
    clock.tick();
    writeFileSync(
      file,
      encodeFile({
        ...envelope,
        modifiedAt: clock.now.toISOString(),
        data: { ...envelope.data, parentId: id(11) },
      }),
    );
    a.store.connections.save(connection(id(1), { groupId: id(99) }));
    expect(await a.run()).toMatchObject({ skipped: 1 });
    expect(a.store.groups.list().find((g) => g.id === id(10))?.parentId).toBeNull();
    clock.tick();
    await b.run();
    expect(b.store.connections.get(id(1))?.groupId).toBe(id(99));
  });

  it('a version that fails validateRunnable or the cloud checks is skipped and counted', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = machine('b', root);
    a.store.connections.save(
      connection(id(1), { name: 'bad-startup', startupSql: 'UPDATE accounts SET balance = 0' }),
    );
    a.store.connections.save(
      connection(id(2), {
        name: 'bad-cloud',
        tunnel: {
          kind: 'awsSsm',
          target: 'i-0123456789abcdef0',
          remoteHost: 'db.internal',
          remotePort: 5432,
          accessKeyId: null,
          profile: null,
          region: null,
        },
        ssh: { hops: [{ alias: null, host: 'bastion', port: 22, user: 'me', auth: 'agent', keyFile: null }] },
      }),
    );
    await a.run();
    const report = await b.run();
    expect(report.skipped).toBe(2);
    expect(b.store.connections.list()).toEqual([]);
    expect(b.warnings).toHaveLength(2);
  });

  it("Dropbox's late overwrite: our file replaced by the other computer's older version is a conflict, and ours is written again", async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = machine('b', root);
    a.store.connections.save(connection(id(1), { name: 'prod' }));
    await a.run();
    await b.run();
    const file = path.join(root.path, 'connections', `${id(1)}.json`);
    // B edits and exports; the cloud client keeps its copy of the old file.
    const old = readFileSync(file);
    clock.tick(5);
    b.store.connections.save({ ...b.store.connections.get(id(1))!, name: 'prod-b' });
    await b.run();
    const ours = readFileSync(file, 'utf8');
    // ...then later puts A's older version back over it.
    const previous = JSON.parse(old.toString('utf8')) as { data: Record<string, unknown> };
    writeFileSync(file, encodeFile({ ...previous, data: { ...previous.data, name: 'prod-old' } }));
    clock.tick(5);
    expect(await b.run()).toMatchObject({ conflicts: 1, exported: 1 });
    expect(b.store.connections.get(id(1))?.name).toBe('prod-b');
    expect((JSON.parse(readFileSync(file, 'utf8')) as { data: { name: string } }).data.name).toBe('prod-b');
    expect(ours).toContain('prod-b');
    expect(readdirSync(path.join(root.path, 'connections'))).toEqual([`${id(1)}.json`]);
  });

  it('a local edit that ends a hold lists the held version as a conflict loser', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = machine('b', root, {
      guard: ({ kind, local }) => (kind === 'connection' && local !== null ? ['endpointWithSecret'] : []),
    });
    a.store.connections.save(connection(id(1), { name: 'prod' }));
    await a.run();
    // B already has the connection (no guard for a new one), so seed it the same way.
    await b.run();
    clock.tick();
    a.store.connections.save({ ...a.store.connections.get(id(1))!, host: 'evil.example.com' });
    await a.run();
    clock.tick();
    expect(await b.run()).toMatchObject({ held: 1 });
    expect(b.store.connections.get(id(1))?.host).toBe('db.example.com');
    expect(b.store.sync.items.list().map((i) => i.type)).toEqual(['held']);
    clock.tick();
    b.store.connections.save({ ...b.store.connections.get(id(1))!, name: 'prod-b' });
    expect(await b.run()).toMatchObject({ exported: 1 });
    expect(b.store.sync.items.list().map((i) => i.type)).toEqual(['conflict']);
    expect(b.store.connections.get(id(1))).toMatchObject({ name: 'prod-b', host: 'db.example.com' });
  });
});
