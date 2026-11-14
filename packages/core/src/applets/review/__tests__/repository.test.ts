import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import { afterEach, describe, expect, it } from 'vitest';

import { ana, harness, projectData, shop, type Harness } from './fakes';

// Review design §2.1 item 3: a repository from a Project (its project file's `review.repository`, else its git
// remote) or from text, and the repositories the App reaches.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A Project in a temporary folder, with a project file when `file` is given. */
function project(h: Harness, gitRemote: string | null, file?: Record<string, unknown>): string {
  const rootPath = mkdtempSync(path.join(tmpdir(), 'suite-review-'));
  dirs.push(rootPath);
  if (file) {
    mkdirSync(path.join(rootPath, `.${brand.executableName}`));
    writeFileSync(path.join(rootPath, `.${brand.executableName}`, 'project.json'), JSON.stringify(file));
  }
  return h.store.projects.insert({
    rootPath,
    data: projectData(gitRemote),
  }).id;
}

const enterprise = { ...ana, id: 'acc-ghes', host: 'github.acme.internal' };
const dataResidency = { ...ana, id: 'acc-ghe', host: 'acme.ghe.com' };

describe('review.repositories.resolve', () => {
  it('resolves typed text, with the default branch and push access of the signed-in account', async () => {
    const h = harness();
    h.github.canPush = false;
    expect(
      await h.service.repositories.resolve({ text: 'https://github.com/acme/shop/pull/128' }, h.signal),
    ).toEqual({ repository: shop, accountId: ana.id, defaultBranch: 'main', canPush: false });
  });

  it('answers without an account, and asks GitHub nothing', async () => {
    const h = harness([]);
    expect(await h.service.repositories.resolve({ text: 'acme/shop' }, h.signal)).toEqual({
      repository: shop,
      accountId: null,
      defaultBranch: null,
      canPush: null,
    });
    expect(h.github.calls).toEqual([]);
  });

  it('refuses text that names no repository', async () => {
    const h = harness();
    await expect(
      h.service.repositories.resolve({ text: 'not a repository' }, h.signal),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notARepository' },
    });
  });

  it.each([
    ['an scp-style remote', 'git@github.com:acme/shop.git', shop],
    ['an https remote', 'https://github.com/acme/shop.git', shop],
    ['an ssh:// remote', 'ssh://git@github.com:22/acme/shop.git', shop],
    [
      'an Enterprise Server remote',
      'git@github.acme.internal:acme/shop.git',
      { host: 'github.acme.internal', owner: 'acme', name: 'shop' },
    ],
    [
      'a ghe.com remote',
      'https://acme.ghe.com/acme/shop.git',
      { host: 'acme.ghe.com', owner: 'acme', name: 'shop' },
    ],
  ])("takes a Project's repository from %s", async (_kind, remote, repository) => {
    const accounts = [ana, enterprise, dataResidency];
    const h = harness(accounts);
    const resolved = await h.service.repositories.resolve({ projectId: project(h, remote) }, h.signal);
    expect(resolved.repository).toEqual(repository);
    expect(resolved.accountId).toBe(accounts.find((a) => a.host === repository.host)?.id);
  });

  it("prefers the project file's review.repository to the git remote", async () => {
    const h = harness([enterprise]);
    const projectId = project(h, 'git@github.com:acme/shop.git', {
      version: 1,
      environments: [{ key: 'local', name: 'Local', tag: 'local' }],
      review: { repository: 'github.acme.internal/acme/legacy' },
    });
    expect(await h.service.repositories.resolve({ projectId }, h.signal)).toMatchObject({
      repository: { host: 'github.acme.internal', owner: 'acme', name: 'legacy' },
      accountId: 'acc-ghes',
    });
  });

  it('answers NOT_FOUND for a Project with neither, and for an unknown Project', async () => {
    const h = harness();
    await expect(
      h.service.repositories.resolve({ projectId: project(h, null) }, h.signal),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(h.service.repositories.resolve({ projectId: 'nope' }, h.signal)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});

describe('review.repositories.list', () => {
  it("lists the repositories the account's App installations reach", async () => {
    const h = harness();
    expect(await h.service.repositories.list(ana.id, h.signal)).toEqual({ items: [shop], truncated: false });
    await expect(h.service.repositories.list('nope', h.signal)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
