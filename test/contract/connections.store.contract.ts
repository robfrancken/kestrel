import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ConnectionDraft } from '@suite/contracts';
import { expect } from 'vitest';

import { contract } from './_harness';

// connections.* stored-config methods (spec 02 §5.4). Owner: WP 1.7. Cases that store a secret need the core's
// SecretBroker.encrypt (WP 1.6) and run on the mock only until it lands.

const draft = (extra: Partial<ConnectionDraft> = {}): ConnectionDraft => ({
  name: 'Contract',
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
  ...extra,
});

const PASSWORD = 'contract-plaintext-password';

contract('connections.store', ({ test }) => {
  test('saves a new connection, then gets, lists and updates it', async ({ core }) => {
    const saved = await core.connections.save({ draft: draft() });
    expect(saved).toMatchObject({
      name: 'Contract',
      engine: 'postgres',
      storedSecrets: [],
      lastUsedAt: null,
    });
    expect(await core.connections.get({ id: saved.id })).toEqual(saved);
    expect((await core.connections.list()).connections.map((c) => c.id)).toContain(saved.id);
    const updated = await core.connections.save({ draft: { ...draft({ name: 'Renamed' }), id: saved.id } });
    expect(updated).toMatchObject({
      id: saved.id,
      name: 'Renamed',
      createdAt: saved.createdAt,
      order: saved.order,
    });
  });

  test('rejects an unknown id or engine', async ({ core }) => {
    await expect(core.connections.save({ draft: { ...draft(), id: 'no-such-id' } })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(core.connections.save({ draft: draft({ engine: 'oracle' }) })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(core.connections.get({ id: 'no-such-id' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test(
    'stores secrets write-only: storedSecrets lists them, no response contains them, null deletes one',
    async ({ core }) => {
      const saved = await core.connections.save({
        draft: draft({ secrets: { dbPassword: PASSWORD, 'sshPassword:0': PASSWORD } }),
      });
      expect(saved.storedSecrets).toEqual(['dbPassword', 'sshPassword:0']);
      const responses = [saved, await core.connections.get({ id: saved.id }), await core.connections.list()];
      for (const response of responses) expect(JSON.stringify(response)).not.toContain(PASSWORD);
      const updated = await core.connections.save({
        draft: { ...draft({ secrets: { 'sshPassword:0': null } }), id: saved.id },
      });
      expect(updated.storedSecrets).toEqual(['dbPassword']);
    },
    { mockOnly: '1.6' },
  );

  test(
    'duplicates with stored secrets, and deletes',
    async ({ core }) => {
      const saved = await core.connections.save({ draft: draft({ secrets: { dbPassword: PASSWORD } }) });
      const copy = await core.connections.duplicate({ id: saved.id });
      expect(copy.id).not.toBe(saved.id);
      expect(copy.name).toBe('Contract copy');
      expect(copy.storedSecrets).toEqual(['dbPassword']);
      await core.connections.delete({ id: saved.id });
      await expect(core.connections.get({ id: saved.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    },
    { mockOnly: '1.6' },
  );

  test('duplicates a connection without secrets, deletes it, and moves one into a group', async ({
    core,
  }) => {
    const saved = await core.connections.save({ draft: draft() });
    const copy = await core.connections.duplicate({ id: saved.id });
    expect(copy).toMatchObject({ name: 'Contract copy', storedSecrets: [] });
    await core.connections.delete({ id: copy.id });
    await expect(core.connections.delete({ id: copy.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const group = await core.groups.save({
      group: { name: 'Contract group', parentId: null, order: 0, collapsed: false },
    });
    await core.connections.move({ items: [{ id: saved.id, groupId: group.id, order: 7 }] });
    expect(await core.connections.get({ id: saved.id })).toMatchObject({ groupId: group.id, order: 7 });
  });

  test(
    'parses a connection URL through its driver',
    async ({ core }) => {
      const { draft: parsed } = await core.connections.parseUrl({
        url: 'postgres://me@db.example.com:6543/shop',
      });
      expect(parsed).toMatchObject({
        engine: 'postgres',
        host: 'db.example.com',
        port: 6543,
        database: 'shop',
      });
    },
    { mockOnly: '1.1' },
  );

  test('rejects a URL no driver handles', async ({ core }) => {
    await expect(core.connections.parseUrl({ url: 'gopher://x/y' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  test('exports without secrets and imports what it exported under new ids', async ({ core }) => {
    const filePath = path.join(tmpdir(), `suite-contract-${process.pid}-${Date.now()}.json`);
    const saved = await core.connections.save({ draft: draft({ name: 'Exported' }) });
    expect(await core.connections.exportFile({ ids: [saved.id], filePath })).toEqual({ count: 1 });
    const { imported, skipped } = await core.connections.importFile({ filePath });
    expect(skipped).toEqual([]);
    expect(imported).toHaveLength(1);
    expect(imported[0]).not.toBe(saved.id);
    expect((await core.connections.get({ id: imported[0] ?? '' })).engine).toBe('postgres');
  });
});
