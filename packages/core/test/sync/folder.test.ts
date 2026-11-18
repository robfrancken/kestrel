import * as fsp from 'node:fs/promises';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

/** What the tests watch and break in node:fs/promises, for the module under test and the helpers it calls. */
const hooks = vi.hoisted(() => ({
  opened: [] as string[],
  failNextRename: false,
  afterWriteFile: null as null | (() => void),
}));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    open: (file: Parameters<typeof real.open>[0], ...rest: [never?, never?]) => {
      hooks.opened.push(String(file));
      return real.open(file, ...rest);
    },
    rename: (from: string, to: string) => {
      if (!hooks.failNextRename) return real.rename(from, to);
      hooks.failNextRename = false;
      return Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }));
    },
    writeFile: async (...args: Parameters<typeof real.writeFile>) => {
      await real.writeFile(...args);
      hooks.afterWriteFile?.();
    },
  };
});

import { encodeFile, SYNC_LIMITS } from '#core/sync/format';
import {
  cleanTemp,
  readTarget,
  removeEntity,
  writeEntity,
  writeManifest,
  type SyncRoot,
} from '#core/sync/folder';

// WP 5.20 plan §3.2.4, review focus 1, and briefs/sync-plan.md changes 7 and 9: the sync folder is untrusted input.
// Every hostile or broken file is skipped, refused or waited out with a reason; nothing outside the folder is read or
// written; and nothing missing counts as a deletion.

const ID = '0191f0a0-0000-7000-8000-000000000001';
const MANIFEST = {
  format: 'suite-sync',
  version: 1,
  createdAt: '2026-11-02T10:00:00.000Z',
  encryption: null,
};
const posix = process.platform !== 'win32';

const roots: string[] = [];
afterEach(() => {
  hooks.opened.length = 0;
  hooks.failNextRename = false;
  hooks.afterWriteFile = null;
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-sync-')));
  roots.push(dir);
  return dir;
}

/** A sync folder with a manifest, and the root as configure records it. */
function folder(): SyncRoot {
  const dir = tempDir();
  writeFileSync(path.join(dir, 'manifest.json'), encodeFile(MANIFEST));
  return { path: dir, realPath: dir };
}

const envelope = (
  id = ID,
  data: unknown = { name: 'prod', host: 'db.example.com' },
  kind = 'connection',
) => ({
  version: 1,
  kind,
  id,
  modifiedAt: '2026-11-02T10:00:00.000Z',
  by: { machine: '0191f0a0-0000-7000-8000-00000000f5c1', label: 'Laptop' },
  data,
});

function put(root: SyncRoot, dir: string, name: string, content: string | Buffer): string {
  mkdirSync(path.join(root.path, dir), { recursive: true });
  const file = path.join(root.path, dir, name);
  writeFileSync(file, content);
  return file;
}

const read = (root: SyncRoot, options: { versionPin?: number | null } = {}) =>
  readTarget(root, { versionPin: options.versionPin ?? null });

describe('readTarget', () => {
  it('reads each kind folder into entries, by kind and id', async () => {
    const root = folder();
    put(root, 'connections', `${ID}.json`, encodeFile(envelope()));
    put(root, 'settings', 'grid.fontSize.json', encodeFile(envelope('grid.fontSize', 14, 'setting')));
    const snapshot = await read(root);
    expect([...snapshot.entries.keys()].sort()).toEqual([`connection/${ID}`, 'setting/grid.fontSize']);
    expect(snapshot.skipped).toBe(0);
    expect(snapshot.manifest.version).toBe(1);
  });

  it('skips an oversized file, and counts it present, never deleted', async () => {
    const root = folder();
    put(root, 'connections', `${ID}.json`, `${'x'.repeat(SYNC_LIMITS.entityBytes + 1)}`);
    const snapshot = await read(root);
    expect(snapshot.entries.size).toBe(0);
    expect(snapshot.present.has(`connection/${ID}`)).toBe(true);
    expect(snapshot.skipped).toBe(1);
  });

  it.runIf(posix)('skips a file that is a link, and never reads its target', async () => {
    const root = folder();
    const outside = path.join(tempDir(), 'id_ed25519');
    writeFileSync(outside, encodeFile(envelope()));
    mkdirSync(path.join(root.path, 'connections'));
    symlinkSync(outside, path.join(root.path, 'connections', `${ID}.json`));
    const snapshot = await read(root);
    expect(snapshot.entries.size).toBe(0);
    expect(snapshot.skipped).toBe(1);
  });

  it.runIf(posix)('refuses a kind folder that is a link, for the whole run', async () => {
    const root = folder();
    const outside = tempDir();
    writeFileSync(path.join(outside, `${ID}.json`), encodeFile(envelope()));
    symlinkSync(outside, path.join(root.path, 'connections'));
    await expect(read(root)).rejects.toMatchObject({ code: 'IO_ERROR', data: { reason: 'symlink' } });
  });

  it('ignores names outside the layout: ../../x.json, ABC.json, con.json, nul.json, com1.json', async () => {
    const root = folder();
    for (const name of ['ABC.json', 'con.json', 'nul.json', 'com1.json', 'notes.txt'])
      put(root, 'connections', name, encodeFile(envelope(name.replace('.json', '').toLowerCase())));
    const snapshot = await read(root);
    expect(snapshot.entries.size).toBe(0);
    expect(snapshot.present.size).toBe(0);
    // A path is built only from a name that matched: ../../x.json can't even be listed as one.
    expect(await read(root)).toMatchObject({ skipped: 0 });
  });

  it('skips an envelope whose id or kind differs from its file name', async () => {
    const root = folder();
    put(root, 'connections', `${ID}.json`, encodeFile(envelope('0191f0a0-0000-7000-8000-000000000002')));
    put(root, 'groups', `${ID}.json`, encodeFile(envelope(ID)));
    const snapshot = await read(root);
    expect(snapshot.entries.size).toBe(0);
    expect(snapshot.skipped).toBe(2);
  });

  it('stops with tooLarge past 10,000 files of one kind, before anything is applied', async () => {
    const root = folder();
    mkdirSync(path.join(root.path, 'snippets'));
    for (let i = 0; i <= SYNC_LIMITS.filesPerKind; i++)
      writeFileSync(path.join(root.path, 'snippets', `s${i}.json`), '');
    await expect(read(root)).rejects.toMatchObject({ code: 'IO_ERROR', data: { reason: 'tooLarge' } });
  }, 60_000);

  it('stops with tooLarge when a kind folder holds 12,001 entries, most of them ignored names', async () => {
    const root = folder();
    mkdirSync(path.join(root.path, 'groups'));
    for (let i = 0; i <= SYNC_LIMITS.entriesPerFolder; i++)
      writeFileSync(path.join(root.path, 'groups', `IGNORED-${i}.txt`), '');
    await expect(read(root)).rejects.toMatchObject({ data: { reason: 'tooLarge' } });
  }, 60_000);

  it('skips a nested-depth bomb without overflowing the stack', async () => {
    const root = folder();
    const deep = `${'['.repeat(100_000)}${']'.repeat(100_000)}`;
    put(root, 'connections', `${ID}.json`, `{"version":1,"data":${deep}}`);
    const snapshot = await read(root);
    expect(snapshot.entries.size).toBe(0);
    expect(snapshot.skipped).toBe(1);
  });

  it('skips a file whose data carries forbidden keys', async () => {
    const root = folder();
    put(
      root,
      'connections',
      `${ID}.json`,
      encodeFile(envelope(ID, { name: 'prod', preConnect: [{ program: 'sh' }] })),
    );
    put(
      root,
      'snippets',
      'snippet-1.json',
      encodeFile(envelope('snippet-1', { name: 'x', body: 'SELECT 1', secretAccessKey: 'k' }, 'snippet')),
    );
    const snapshot = await read(root);
    expect(snapshot.entries.size).toBe(0);
    expect(snapshot.skipped).toBe(2);
  });

  it('skips a half-written file for this run, and counts it present', async () => {
    const root = folder();
    put(root, 'connections', `${ID}.json`, encodeFile(envelope()).subarray(0, 40));
    const snapshot = await read(root);
    expect(snapshot.entries.size).toBe(0);
    expect(snapshot.present.has(`connection/${ID}`)).toBe(true);
  });

  it('counts an iCloud placeholder as present and unread', async () => {
    const root = folder();
    put(root, 'connections', `.${ID}.json.icloud`, 'placeholder');
    const snapshot = await read(root);
    expect(snapshot.entries.size).toBe(0);
    expect(snapshot.present.has(`connection/${ID}`)).toBe(true);
    expect(snapshot.skipped).toBe(0);
  });

  it.runIf(posix)('refuses a root swapped for a link with targetMissing', async () => {
    const root = folder();
    const moved = `${root.path}-moved`;
    roots.push(moved);
    await fsp.rename(root.path, moved);
    symlinkSync(folder().path, root.path);
    await expect(read(root)).rejects.toMatchObject({ code: 'IO_ERROR', data: { reason: 'targetMissing' } });
  });

  it('a missing manifest is targetMissing, never "delete everything"', async () => {
    const root = folder();
    rmSync(path.join(root.path, 'manifest.json'));
    put(root, 'connections', `${ID}.json`, encodeFile(envelope()));
    await expect(read(root)).rejects.toMatchObject({ data: { reason: 'targetMissing' } });
  });

  it('a manifest whose version is lower than the pin is manifestInvalid', async () => {
    const root = folder();
    writeFileSync(path.join(root.path, 'manifest.json'), encodeFile({ ...MANIFEST, version: 0 }));
    await expect(read(root, { versionPin: 1 })).rejects.toMatchObject({
      data: { reason: 'manifestInvalid' },
    });
    writeFileSync(path.join(root.path, 'manifest.json'), encodeFile({ ...MANIFEST, version: 2 }));
    await expect(read(root, { versionPin: 1 })).rejects.toMatchObject({ data: { reason: 'formatTooNew' } });
  });

  it('a missing kind folder is reported as missing, so the engine reads its entities as unread, never deleted', async () => {
    const root = folder();
    put(root, 'groups', 'g1.json', encodeFile(envelope('g1', { name: 'Shop' }, 'group')));
    const snapshot = await read(root);
    expect(snapshot.missingKinds.has('connection')).toBe(true);
    expect(snapshot.missingKinds.has('group')).toBe(false);
  });

  it('stops with tooLarge past 1,000 entries in the root', async () => {
    const root = folder();
    for (let i = 0; i <= SYNC_LIMITS.entriesInRoot; i++) writeFileSync(path.join(root.path, `junk-${i}`), '');
    await expect(read(root)).rejects.toMatchObject({ data: { reason: 'tooLarge' } });
  });

  it('nothing outside the root is opened', async () => {
    const root = folder();
    put(root, 'connections', `${ID}.json`, encodeFile(envelope()));
    put(root, 'settings', 'grid.fontSize.json', encodeFile(envelope('grid.fontSize', 14, 'setting')));
    hooks.opened.length = 0;
    await read(root);
    await writeEntity(root, envelope(ID, { name: 'renamed' }) as never);
    expect(hooks.opened.length).toBeGreaterThan(0);
    for (const file of hooks.opened)
      expect(path.resolve(file).startsWith(`${root.path}${path.sep}`), file).toBe(true);
  });
});

describe('writing', () => {
  it('writes canonical bytes with mode 0600 into the kind folder, and removes by name', async () => {
    const root = folder();
    await writeEntity(root, envelope() as never);
    const file = path.join(root.path, 'connections', `${ID}.json`);
    expect((await fsp.readFile(file)).equals(encodeFile(envelope()))).toBe(true);
    if (posix) expect((await fsp.stat(file)).mode & 0o777).toBe(0o600);
    expect((await read(root)).entries.has(`connection/${ID}`)).toBe(true);
    await removeEntity(root, 'connection', ID);
    await removeEntity(root, 'connection', ID);
    expect((await read(root)).entries.size).toBe(0);
  });

  it('refuses a name outside the layout before touching the disk', async () => {
    const root = folder();
    await expect(writeEntity(root, envelope('../../x') as never)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(removeEntity(root, 'connection', 'con')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it.runIf(posix)('beforeRename refuses when the kind folder was swapped for a link mid-write', async () => {
    const root = folder();
    mkdirSync(path.join(root.path, 'connections'));
    const outside = tempDir();
    // Between the temp file and the rename, the folder becomes a link to somewhere else.
    hooks.afterWriteFile = () => {
      hooks.afterWriteFile = null;
      rmSync(path.join(root.path, 'connections'), { recursive: true, force: true });
      symlinkSync(outside, path.join(root.path, 'connections'));
    };
    await expect(writeEntity(root, envelope() as never)).rejects.toMatchObject({
      code: 'IO_ERROR',
      data: { reason: 'symlink' },
    });
    expect(await fsp.readdir(outside)).toEqual([]);
  });

  it('writes are atomic: a failed rename leaves the old file', async () => {
    const root = folder();
    await writeEntity(root, envelope() as never);
    const file = path.join(root.path, 'connections', `${ID}.json`);
    const before = await fsp.readFile(file);
    hooks.failNextRename = true;
    await expect(writeEntity(root, envelope(ID, { name: 'new' }) as never)).rejects.toMatchObject({
      code: 'IO_ERROR',
    });
    expect((await fsp.readFile(file)).equals(before)).toBe(true);
    expect(await fsp.readdir(path.join(root.path, 'connections'))).toEqual([`${ID}.json`]);
  });

  it('writeManifest replaces the manifest atomically', async () => {
    const root = folder();
    await writeManifest(root, { ...MANIFEST, createdAt: '2026-11-03T00:00:00.000Z' } as never);
    expect((await read(root)).manifest.createdAt).toBe('2026-11-03T00:00:00.000Z');
  });

  // Review of #495, item 2: no adapter bug can write a plaintext secret, a preConnect or a timestamp.
  it('refuses to write an envelope the schema refuses or whose data carries forbidden keys', async () => {
    const root = folder();
    for (const data of [
      { name: 'prod', password: 'hunter2' },
      { name: 'prod', preConnect: [] },
      { updatedAt: 'x' },
    ])
      await expect(
        writeEntity(root, envelope(ID, data) as never),
        JSON.stringify(data),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    await expect(writeEntity(root, { ...envelope(), extra: true } as never)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(
      writeEntity(root, {
        ...envelope('g1', { name: 'Shop' }, 'group'),
        secrets: { dbPassword: 'x' },
      } as never),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect((await read(root)).entries.size).toBe(0);
  });

  // Review of #495, item 3.
  it.runIf(posix)(
    'removeEntity refuses a kind folder that is a link, and deletes nothing through it',
    async () => {
      const root = folder();
      const outside = tempDir();
      writeFileSync(path.join(outside, `${ID}.json`), encodeFile(envelope()));
      symlinkSync(outside, path.join(root.path, 'connections'));
      await expect(removeEntity(root, 'connection', ID)).rejects.toMatchObject({
        data: { reason: 'symlink' },
      });
      expect(await fsp.readdir(outside)).toEqual([`${ID}.json`]);
    },
  );

  // Review of #495, item 4: once the root is checked, paths are built on its realpath, not the path that led there.
  it.runIf(posix)(
    'reads and writes through the recorded realpath when the configured path is a link to it',
    async () => {
      const real = folder();
      const link = path.join(tempDir(), 'link');
      symlinkSync(real.path, link);
      const root: SyncRoot = { path: link, realPath: real.path };
      await writeEntity(root, envelope() as never);
      hooks.opened.length = 0;
      expect((await read(root)).entries.size).toBe(1);
      expect(hooks.opened.length).toBeGreaterThan(0);
      for (const file of hooks.opened) expect(file.startsWith(`${real.path}${path.sep}`), file).toBe(true);
    },
  );

  // Review of #495, item 5.
  it.runIf(posix)('a sync file is 0600 after every write, even one that was wider', async () => {
    const root = folder();
    await writeEntity(root, envelope() as never);
    const file = path.join(root.path, 'connections', `${ID}.json`);
    await fsp.chmod(file, 0o644);
    await writeEntity(root, envelope(ID, { name: 'renamed' }) as never);
    expect((await fsp.stat(file)).mode & 0o777).toBe(0o600);
    await fsp.chmod(path.join(root.path, 'manifest.json'), 0o644);
    await writeManifest(root, { ...MANIFEST } as never);
    expect((await fsp.stat(path.join(root.path, 'manifest.json'))).mode & 0o777).toBe(0o600);
  });

  it('cleanTemp removes our temp files older than an hour and nothing else', async () => {
    const root = folder();
    const old = new Date(Date.now() - 2 * 3600_000);
    const ours = put(root, 'connections', `${ID}.json.0123456789ab.tmp`, 'x');
    const fresh = put(root, 'connections', `${ID}.json.ba9876543210.tmp`, 'x');
    const rootTemp = put(root, '.', 'manifest.json.0123456789ab.tmp', 'x');
    const theirs = put(root, 'connections', 'notes.tmp', 'x');
    const entity = put(root, 'connections', `${ID}.json`, encodeFile(envelope()));
    for (const file of [ours, rootTemp, theirs, entity]) utimesSync(file, old, old);
    await cleanTemp(root);
    const left = await fsp.readdir(path.join(root.path, 'connections'));
    expect(left.sort()).toEqual([path.basename(fresh), `${ID}.json`, 'notes.tmp'].sort());
    expect(await fsp.readdir(root.path)).not.toContain('manifest.json.0123456789ab.tmp');
  });
});
