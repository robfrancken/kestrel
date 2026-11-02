import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, vi } from 'vitest';

import { contract } from './_harness';

// connections.external.* (WP 2.8). The core target reads a fixture home (SUITE_IMPORT_HOME) holding the same sources
// the mock ships: TablePlus and Beekeeper Studio found, DBeaver not. Sequel Ace keeps its favorites where macOS asks
// first, so detection doesn't look there and the user chooses its file (ROB-130).

const FIXTURES = path.join(import.meta.dirname, '../../packages/core/test/importers/fixtures');

let home: string;

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'suite-contract-home-'));
  const support = path.join(home, 'Library', 'Application Support');
  mkdirSync(path.join(support, 'com.tinyapp.TablePlus', 'Data'), { recursive: true });
  copyFileSync(
    path.join(FIXTURES, 'tableplus', 'Connections.plist'),
    path.join(support, 'com.tinyapp.TablePlus', 'Data', 'Connections.plist'),
  );
  mkdirSync(path.join(support, 'beekeeper-studio'), { recursive: true });
  const db = new Database(path.join(support, 'beekeeper-studio', 'app.db'));
  db.exec(readFileSync(path.join(FIXTURES, 'beekeeper', 'app.sql'), 'utf8'));
  db.close();
  vi.stubEnv('SUITE_IMPORT_HOME', home);
  vi.stubEnv('SUITE_IMPORT_PLATFORM', 'darwin');
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

contract('connections.external', ({ test }) => {
  test('detect lists every source, with a path and a count for the ones found', async ({ core }) => {
    const { sources } = await core.connections.external.detect();
    expect(sources.map((s) => s.source)).toEqual(['tableplus', 'dbeaver', 'beekeeper', 'sequelAce']);
    const found = Object.fromEntries(sources.map((s) => [s.source, s]));
    for (const source of ['tableplus', 'beekeeper']) {
      expect(found[source]).toMatchObject({ status: 'found', found: true });
      expect(found[source]?.path).toEqual(expect.any(String));
      expect(found[source]?.count).toBeGreaterThan(0);
    }
    expect(found['dbeaver']).toEqual({
      source: 'dbeaver',
      status: 'notFound',
      found: false,
      path: null,
      count: null,
    });
  });

  test('detect asks for the file of a source where macOS asks first, with where it usually is', async ({
    core,
  }) => {
    const { sources } = await core.connections.external.detect();
    expect(sources.find((s) => s.source === 'sequelAce')).toEqual({
      source: 'sequelAce',
      status: 'chooseFile',
      found: false,
      path: expect.stringContaining('com.sequel-ace.sequel-ace') as unknown,
      count: null,
    });
  });

  test('read returns candidates with unique keys, no secrets, and unsupported engines marked', async ({
    core,
  }) => {
    const { candidates } = await core.connections.external.read({
      source: 'tableplus',
      includeSecrets: false,
    });
    expect(candidates.length).toBeGreaterThan(1);
    expect(new Set(candidates.map((c) => c.key)).size).toBe(candidates.length);
    for (const candidate of candidates) {
      expect(candidate.draft.secrets).toBeUndefined();
      expect(candidate.secretsIncluded).toBe(false);
    }
    const unsupported = candidates.find((c) => !c.supported);
    expect(unsupported?.warnings.length).toBeGreaterThan(0);
  });

  test('read rejects NOT_FOUND for a source that is not on this computer, or whose file must be chosen', async ({
    core,
  }) => {
    for (const source of ['dbeaver', 'sequelAce'] as const)
      await expect(core.connections.external.read({ source, includeSecrets: false })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
  });

  test('import saves into a new group named after the source and skips unsupported engines', async ({
    core,
  }) => {
    const { candidates } = await core.connections.external.read({
      source: 'tableplus',
      includeSecrets: false,
    });
    const { imported, skipped } = await core.connections.external.import({
      items: candidates.map(({ key, draft }) => ({ key, draft })),
      groupId: null,
    });
    expect(imported).toHaveLength(candidates.filter((c) => c.supported).length);
    expect(skipped.map((s) => s.key)).toEqual(candidates.filter((c) => !c.supported).map((c) => c.key));

    const { connections, groups } = await core.connections.list();
    const group = groups.find((g) => g.name === 'TablePlus' && g.parentId === null);
    expect(group).toBeDefined();
    const ids = new Set<string | null | undefined>([
      group?.id,
      ...groups.filter((g) => g.parentId === group?.id).map((g) => g.id),
    ]);
    for (const id of imported) expect(ids.has(connections.find((c) => c.id === id)?.groupId)).toBe(true);
  });

  test('import appends " (imported)" when a name is taken', async ({ core }) => {
    const { candidates } = await core.connections.external.read({
      source: 'beekeeper',
      includeSecrets: false,
    });
    const first = candidates.find((c) => c.supported);
    if (!first) throw new Error('no supported candidate');
    const items = [{ key: first.key, draft: first.draft }];
    await core.connections.external.import({ items, groupId: null });
    const { imported } = await core.connections.external.import({ items, groupId: null });
    expect((await core.connections.get({ id: imported[0] ?? '' })).name).toBe(
      `${first.draft.name} (imported)`,
    );
  });

  test('import into a chosen group', async ({ core }) => {
    const group = await core.groups.save({
      group: { name: 'Chosen', parentId: null, order: 0, collapsed: false },
    });
    const { candidates } = await core.connections.external.read({
      source: 'beekeeper',
      includeSecrets: false,
    });
    const first = candidates.find((c) => c.supported);
    if (!first) throw new Error('no supported candidate');
    const { imported } = await core.connections.external.import({
      items: [{ key: first.key, draft: first.draft }],
      groupId: group.id,
    });
    const { groupId } = await core.connections.get({ id: imported[0] ?? '' });
    const { groups } = await core.connections.list();
    // The chosen group, or a folder the source had, rebuilt below it.
    const parentId = groups.find((g) => g.id === groupId)?.parentId;
    expect(groupId === group.id || parentId === group.id).toBe(true);
  });

  test('import stores neither startup SQL nor a pre-connect command, whatever the draft carries', async ({
    core,
  }) => {
    const { candidates } = await core.connections.external.read({
      source: 'beekeeper',
      includeSecrets: false,
    });
    const first = candidates.find((c) => c.supported);
    if (!first) throw new Error('no supported candidate');
    // A candidate read from another app never carries them; the renderer's draft might.
    expect(first.draft.startupSql ?? null).toBeNull();
    expect(first.draft.preConnect ?? null).toBeNull();
    const draft = {
      ...first.draft,
      startupSql: 'SELECT 1',
      preConnect: {
        command: process.execPath,
        args: [],
        env: {},
        cwd: null,
        output: 'none' as const,
        timeoutSeconds: 30,
      },
    };
    const { imported } = await core.connections.external.import({
      items: [{ key: first.key, draft }],
      groupId: null,
    });
    const saved = await core.connections.get({ id: imported[0] ?? '' });
    expect(saved.startupSql ?? null).toBeNull();
    expect(saved.preConnect ?? null).toBeNull();
  });
  test('import stores neither a cloud tunnel nor cloud sign-in, whatever the draft carries (WP 4.1)', async ({
    core,
  }) => {
    const { candidates } = await core.connections.external.read({
      source: 'beekeeper',
      includeSecrets: false,
    });
    const first = candidates.find((c) => c.supported);
    if (!first) throw new Error('no supported candidate');
    expect(first.draft.tunnel ?? null).toBeNull();
    expect(first.draft.auth ?? null).toBeNull();
    // A tunnel runs a program, so neither may come from an import (database 1.x E16).
    const draft = {
      ...first.draft,
      ssh: null,
      tunnel: {
        kind: 'awsSsm' as const,
        target: 'i-0123456789abcdef0',
        accessKeyId: null,
        remoteHost: 'db.internal',
        remotePort: 5432,
        profile: null,
        region: null,
      },
      auth: { kind: 'awsRdsIam' as const, accessKeyId: null, profile: null, region: null },
    };
    const { imported } = await core.connections.external.import({
      items: [{ key: first.key, draft }],
      groupId: null,
    });
    const saved = await core.connections.get({ id: imported[0] ?? '' });
    expect(saved.tunnel ?? null).toBeNull();
    expect(saved.auth ?? null).toBeNull();
  });
});
