import { lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';
import { describe, expect, it, vi } from 'vitest';

import { useCore } from './core';
import { LOCAL, PRODUCTION } from './projects';

// code.scratchpads.* through the core (run-code design §4, §10): CRUD, links, shared files.

const start = useCore();
const shared = (root: string) => path.join(root, `.${brand.executableName}`, 'code');

async function withProject(t: ReturnType<typeof start>) {
  const root = t.folder();
  const project = await t.client.projects.create({ rootPath: root });
  await t.client.projects.update({ projectId: project.id, patch: { environments: [LOCAL, PRODUCTION] } });
  return { root, projectId: project.id };
}

const linksOf = (t: ReturnType<typeof start>, projectId: string) =>
  t.store.projectLinks
    .forProject(projectId)
    .filter((l) => l.applet === 'code')
    .map((l) => `${l.environmentKey}:${l.targetId}`);

describe('scratchpads', () => {
  it('creates, gets, lists, updates and removes', async () => {
    const t = start();
    const { client } = t;
    const pad = await client.code.scratchpads.create({
      draft: { name: 'tmp', code: 'return 1;', projectId: null, environmentKey: null },
    });
    expect(await client.code.scratchpads.get({ id: pad.id })).toEqual(pad);
    expect((await client.code.scratchpads.list({})).personal).toEqual([pad]);
    const updated = await client.code.scratchpads.update({ id: pad.id, patch: { code: 'return 2;' } });
    expect(updated).toMatchObject({ id: pad.id, name: 'tmp', code: 'return 2;' });
    await client.code.scratchpads.remove({ id: pad.id });
    await expect(client.code.scratchpads.get({ id: pad.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(client.code.scratchpads.remove({ id: pad.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(client.code.scratchpads.update({ id: pad.id, patch: {} })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it("links a Project scratchpad under its environment or the Project's first, and moves the link", async () => {
    const t = start();
    const { projectId } = await withProject(t);
    const other = await t.client.projects.create({ rootPath: t.folder() });
    const pad = await t.client.code.scratchpads.create({
      draft: { name: 'users', code: '', projectId, environmentKey: null },
    });
    expect(linksOf(t, projectId)).toEqual([`local:${pad.id}`]);
    t.events.length = 0;
    await t.client.code.scratchpads.update({ id: pad.id, patch: { environmentKey: 'production' } });
    expect(linksOf(t, projectId)).toEqual([`production:${pad.id}`]);
    await t.client.code.scratchpads.update({ id: pad.id, patch: { name: 'renamed' } });
    await t.client.code.scratchpads.update({ id: pad.id, patch: { projectId: other.id } });
    expect(linksOf(t, projectId)).toEqual([]);
    expect(linksOf(t, other.id)).toEqual([`local:${pad.id}`]);
    expect(await t.client.code.scratchpads.get({ id: pad.id })).toMatchObject({
      projectId: other.id,
      environmentKey: null,
    });
    await t.client.code.scratchpads.update({ id: pad.id, patch: { projectId: null } });
    expect(linksOf(t, other.id)).toEqual([]);
    await t.client.code.scratchpads.update({
      id: pad.id,
      patch: { projectId, environmentKey: 'production' },
    });
    await t.client.code.scratchpads.remove({ id: pad.id });
    expect(linksOf(t, projectId)).toEqual([]);
    await vi.waitFor(() => expect(t.of('projects.changed')).toHaveLength(6));
    expect(t.of('projects.changed')).toEqual([
      { projectId, reason: 'links' },
      { projectId, reason: 'links' },
      { projectId: other.id, reason: 'links' },
      { projectId: other.id, reason: 'links' },
      { projectId, reason: 'links' },
      { projectId, reason: 'links' },
    ]);
  });

  it('refuses an unknown Project or environment', async () => {
    const t = start();
    const { projectId } = await withProject(t);
    const draft = { name: 'x', code: '', projectId, environmentKey: 'nope' };
    await expect(t.client.code.scratchpads.create({ draft })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      t.client.code.scratchpads.create({ draft: { ...draft, projectId: 'nope', environmentKey: null } }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await t.client.code.scratchpads.list({ projectId })).personal).toEqual([]);
  });

  it('lists shared files by name, skipping big, linked and non-PHP files', async () => {
    const t = start();
    const { root, projectId } = await withProject(t);
    expect((await t.client.code.scratchpads.list({ projectId })).shared).toEqual([]);
    mkdirSync(shared(root), { recursive: true });
    writeFileSync(path.join(shared(root), 'b.php'), 'return 2;');
    writeFileSync(path.join(shared(root), 'a.php'), 'return 1;');
    writeFileSync(path.join(shared(root), 'notes.txt'), 'x');
    writeFileSync(path.join(shared(root), 'big.php'), 'x'.repeat(1024 * 1024 + 1));
    mkdirSync(path.join(shared(root), 'dir.php'));
    symlinkSync(path.join(shared(root), 'a.php'), path.join(shared(root), 'link.php'));
    const list = (await t.client.code.scratchpads.list({ projectId })).shared;
    expect(list.map((s) => [s.fileName, s.name, s.code])).toEqual([
      ['a.php', 'a', 'return 1;'],
      ['b.php', 'b', 'return 2;'],
    ]);
    expect(list[0]?.projectId).toBe(projectId);
    await expect(t.client.code.scratchpads.list({ projectId: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('writes a shared file exactly in the shared folder, atomically', async () => {
    const t = start();
    const { root, projectId } = await withProject(t);
    const written = await t.client.code.scratchpads.writeShared({
      projectId,
      fileName: 'x.php',
      code: 'return 3;',
    });
    expect(written).toMatchObject({ projectId, fileName: 'x.php', name: 'x', code: 'return 3;' });
    expect(readFileSync(path.join(shared(root), 'x.php'), 'utf8')).toBe('return 3;');
    expect(readdirSync(shared(root))).toEqual(['x.php']);
    expect((await t.client.code.scratchpads.list({ projectId })).shared).toEqual([written]);
  });

  it('refuses a shared folder that links outside the Project', async () => {
    const t = start();
    const { root, projectId } = await withProject(t);
    const elsewhere = t.folder();
    mkdirSync(path.join(root, `.${brand.executableName}`), { recursive: true });
    symlinkSync(elsewhere, shared(root));
    await expect(
      t.client.code.scratchpads.writeShared({ projectId, fileName: 'x.php', code: '' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(readdirSync(elsewhere)).toEqual([]);
    writeFileSync(path.join(elsewhere, 'leak.php'), 'secret');
    expect((await t.client.code.scratchpads.list({ projectId })).shared).toEqual([]);
  });

  it('replaces a shared file that links outside the Project, and leaves its target alone', async () => {
    const t = start();
    const { root, projectId } = await withProject(t);
    const elsewhere = t.folder();
    const outsideFile = path.join(elsewhere, 'target.php');
    writeFileSync(outsideFile, 'theirs');
    mkdirSync(shared(root), { recursive: true });
    const link = path.join(shared(root), 'x.php');
    symlinkSync(outsideFile, link);
    await t.client.code.scratchpads.writeShared({ projectId, fileName: 'x.php', code: 'mine' });
    expect(readFileSync(outsideFile, 'utf8')).toBe('theirs');
    expect(lstatSync(link).isSymbolicLink()).toBe(false);
    expect(readFileSync(link, 'utf8')).toBe('mine');
  });

  it('refuses a dot folder that links outside the Project', async () => {
    const t = start();
    const root = t.folder();
    const { id: projectId } = await t.client.projects.create({ rootPath: root });
    const elsewhere = t.folder();
    symlinkSync(elsewhere, path.join(root, `.${brand.executableName}`));
    await expect(
      t.client.code.scratchpads.writeShared({ projectId, fileName: 'x.php', code: '' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  // The hunt of 2026-11-20, C3: the file is PHP to every other tool, so it opens with `<?php`; a scratchpad that has its
  // own keeps it as written.
  it('saves to the repository as a valid PHP file, adding `<?php` only when the code has none', async () => {
    const t = start();
    const { root, projectId } = await withProject(t);
    const bare = await t.client.code.scratchpads.create({
      draft: { name: 'bare', code: "echo 'hi';", projectId, environmentKey: null },
    });
    const tagged = await t.client.code.scratchpads.create({
      draft: { name: 'tagged', code: "\n<?PHP\necho 'hi';", projectId, environmentKey: null },
    });
    await t.client.code.scratchpads.saveToRepository({ id: bare.id });
    await t.client.code.scratchpads.saveToRepository({ id: tagged.id });
    expect(readFileSync(path.join(shared(root), 'bare.php'), 'utf8')).toBe("<?php\n\necho 'hi';");
    expect(readFileSync(path.join(shared(root), 'tagged.php'), 'utf8')).toBe("\n<?PHP\necho 'hi';");
  });

  it('saves to the repository, never overwriting without asking', async () => {
    const t = start();
    const { root, projectId } = await withProject(t);
    const pad = await t.client.code.scratchpads.create({
      draft: { name: 'Top Users!', code: 'return 1;', projectId, environmentKey: null },
    });
    const file = path.join(shared(root), 'top-users.php');
    expect(await t.client.code.scratchpads.saveToRepository({ id: pad.id })).toEqual({
      status: 'written',
      path: file,
    });
    writeFileSync(file, 'edited by a teammate');
    expect(await t.client.code.scratchpads.saveToRepository({ id: pad.id })).toEqual({
      status: 'exists',
      path: file,
    });
    expect(readFileSync(file, 'utf8')).toBe('edited by a teammate');
    expect(await t.client.code.scratchpads.saveToRepository({ id: pad.id, overwrite: true })).toEqual({
      status: 'written',
      path: file,
    });
    expect(readFileSync(file, 'utf8')).toBe('<?php\n\nreturn 1;');
    const global = await t.client.code.scratchpads.create({
      draft: { name: 'g', code: '', projectId: null, environmentKey: null },
    });
    await expect(t.client.code.scratchpads.saveToRepository({ id: global.id })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});
