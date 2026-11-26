import { describe, expect, it } from 'vitest';

import { PROJECT_IDS, SAVED_SERVER_IDS } from '../src/testing';
import { ids, memoryStorage, record, setup } from './helpers';

// projects.* in the mock core (suite integration design §4.1, §4.6).

const SHOP = '/Users/dev/Code/shop';
const BLOG = '/Users/dev/Code/blog';
const BROKEN = '/Users/dev/Code/broken';

describe('projects.*', () => {
  it('detects a fixture folder without saving, and rejects an unknown one', async () => {
    const { core, close } = setup();
    expect(await core.projects.detect({ rootPath: SHOP })).toMatchObject({
      laravel: true,
      phpConstraint: '^8.3',
    });
    expect((await core.projects.detect({ rootPath: SHOP })).fileState).toBe('ok');
    expect((await core.projects.detect({ rootPath: BLOG })).fileState).toBe('absent');
    expect((await core.projects.detect({ rootPath: BROKEN })).fileState).toBe('invalid');
    // 2.83.0: whether the folder holds a PHP app; blog is plain PHP, site is Node.
    expect((await core.projects.detect({ rootPath: BLOG })).php).toBe(true);
    expect((await core.projects.detect({ rootPath: '/Users/dev/Code/site' })).php).toBe(false);
    expect(await core.projects.list()).toEqual([]);
    await expect(core.projects.detect({ rootPath: '/nowhere' })).rejects.toMatchObject({
      code: 'PROJECT_FOLDER_MISSING',
    });
    close();
  });

  it('creates Projects from the file or the folder name, and refuses a taken or missing folder', async () => {
    const { core, close } = setup();
    const events = record(core, ['projects.changed']);
    const shop = await core.projects.create({ rootPath: SHOP });
    expect(shop).toMatchObject({ name: 'shop', fileState: 'ok', missing: false, fileError: null });
    expect(shop.environments.map((e) => e.key)).toEqual(['local', 'staging', 'production']);
    const blog = await core.projects.create({ rootPath: BLOG, name: 'My blog' });
    expect(blog).toMatchObject({ name: 'My blog', fileState: 'absent' });
    expect(blog.environments).toEqual([{ key: 'local', name: 'Local', tag: 'local' }]);
    expect((await core.projects.create({ rootPath: BROKEN })).fileError).toMatchObject({ line: 4 });
    await expect(core.projects.create({ rootPath: SHOP })).rejects.toMatchObject({
      code: 'PROJECT_FOLDER_TAKEN',
    });
    await expect(core.projects.create({ rootPath: '/nowhere' })).rejects.toMatchObject({
      code: 'PROJECT_FOLDER_MISSING',
    });
    expect((await core.projects.list()).map((p) => p.name)).toEqual(['broken', 'My blog', 'shop']);
    expect(await core.projects.get({ projectId: shop.id })).toEqual(shop);
    expect(events.map((e) => e.payload)).toEqual([
      { projectId: shop.id, reason: 'record' },
      { projectId: blog.id, reason: 'record' },
      expect.objectContaining({ reason: 'record' }),
    ]);
    close();
  });

  it('accepts any folder under the OS temp folder as an empty one', async () => {
    const { core, close } = setup();
    const project = await core.projects.create({ rootPath: '/tmp/suite-contract-project-abc' });
    expect(project).toMatchObject({
      name: 'suite-contract-project-abc',
      fileState: 'absent',
      missing: false,
    });
    close();
  });

  it('updates the record, and environment edits write the file when it exists', async () => {
    const { core, close } = setup();
    const blog = await core.projects.create({ rootPath: BLOG });
    const events = record(core, ['projects.changed']);
    const environments = [
      { key: 'local', name: 'Local', tag: 'local' as const },
      { key: 'production', name: 'Live', tag: 'production' as const },
    ];
    const updated = await core.projects.update({
      projectId: blog.id,
      patch: { name: 'Blog', color: '#112233', environments },
    });
    expect(updated).toMatchObject({ name: 'Blog', color: '#112233', environments, fileState: 'absent' });
    expect(events.map((e) => e.payload)).toEqual([{ projectId: blog.id, reason: 'record' }]);

    const shop = await core.projects.create({ rootPath: SHOP });
    const renamed = shop.environments.map((e) => (e.key === 'staging' ? { ...e, name: 'Stage' } : e));
    expect(
      (await core.projects.update({ projectId: shop.id, patch: { environments: renamed } })).environments,
    ).toEqual(renamed);
    expect((await core.projects.get({ projectId: shop.id })).fileState).toBe('ok');
    close();
  });

  it('refuses environment edits and writes while the file is invalid', async () => {
    const { core, close } = setup();
    const broken = await core.projects.create({ rootPath: BROKEN });
    await expect(
      core.projects.update({
        projectId: broken.id,
        patch: { environments: [{ key: 'local', name: 'Local', tag: 'local' }] },
      }),
    ).rejects.toMatchObject({ code: 'PROJECT_FILE_INVALID' });
    await expect(core.projects.writeFile({ projectId: broken.id })).rejects.toMatchObject({
      code: 'PROJECT_FILE_INVALID',
    });
    expect(
      await core.projects.update({ projectId: broken.id, patch: { name: 'Fixed later' } }),
    ).toMatchObject({
      name: 'Fixed later',
    });
    close();
  });

  it('moves a Project to another folder (Locate…), re-reading its facts', async () => {
    const { core, close } = setup({ scenario: 'projects' });
    await expect(
      core.projects.update({ projectId: PROJECT_IDS.oldShop, patch: { rootPath: SHOP } }),
    ).rejects.toMatchObject({ code: 'PROJECT_FOLDER_TAKEN' });
    await expect(
      core.projects.update({ projectId: PROJECT_IDS.oldShop, patch: { rootPath: '/nowhere' } }),
    ).rejects.toMatchObject({ code: 'PROJECT_FOLDER_MISSING' });
    const moved = await core.projects.update({ projectId: PROJECT_IDS.oldShop, patch: { rootPath: BLOG } });
    expect(moved).toMatchObject({ rootPath: BLOG, missing: false, detected: { phpConstraint: '>=8.1' } });
    close();
  });

  it('writes the project file (Save to repository) and flips fileState to ok', async () => {
    const { core, close } = setup();
    const blog = await core.projects.create({ rootPath: BLOG });
    const events = record(core, ['projects.changed']);
    expect(await core.projects.writeFile({ projectId: blog.id })).toMatchObject({ fileState: 'ok' });
    expect((await core.projects.get({ projectId: blog.id })).fileState).toBe('ok');
    expect(events.map((e) => e.payload)).toEqual([{ projectId: blog.id, reason: 'file' }]);
    // The file stays with the folder: a new Project there reads it.
    await core.projects.remove({ projectId: blog.id });
    expect((await core.projects.create({ rootPath: BLOG })).fileState).toBe('ok');
    close();
  });

  it('links, resolves and unlinks, checking the Project, environment and target', async () => {
    const { core, close } = setup();
    const shop = await core.projects.create({ rootPath: SHOP });
    const ref = {
      projectId: shop.id,
      environmentKey: 'production',
      applet: 'database',
      kind: 'connection',
      targetId: ids.prodEu,
    };
    const events = record(core, ['projects.changed']);
    await core.projects.link(ref);
    await core.projects.link(ref); // already linked: no duplicate
    await core.projects.link({ ...ref, applet: 'later', kind: 'thing', targetId: 'thing-1' }); // a kind the core doesn't know yet
    const resolved = await core.projects.resolve({ projectId: shop.id, environmentKey: 'production' });
    expect(resolved.environment).toEqual({ key: 'production', name: 'Production', tag: 'production' });
    expect(resolved.links).toEqual([
      {
        applet: 'database',
        kind: 'connection',
        targetId: ids.prodEu,
        name: 'prod-eu',
        environment: 'production',
      },
      { applet: 'later', kind: 'thing', targetId: 'thing-1', name: 'thing-1', environment: null },
    ]);
    await expect(core.projects.link({ ...ref, targetId: 'no-such-connection' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(core.projects.link({ ...ref, environmentKey: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(core.projects.link({ ...ref, projectId: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await core.projects.unlink(ref);
    expect(
      (await core.projects.resolve({ projectId: shop.id, environmentKey: 'production' })).links.map(
        (l) => l.kind,
      ),
    ).toEqual(['thing']);
    expect(events.map((e) => e.payload.reason)).toEqual(['links', 'links', 'links']);
    close();
  });

  it('answers NOT_FOUND for an unknown environment key or Project in resolve', async () => {
    const { core, close } = setup({ scenario: 'projects' });
    await expect(
      core.projects.resolve({ projectId: PROJECT_IDS.shop, environmentKey: 'nope' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(core.projects.resolve({ projectId: 'nope', environmentKey: 'local' })).rejects.toMatchObject(
      {
        code: 'NOT_FOUND',
      },
    );
    await expect(core.projects.get({ projectId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    close();
  });

  it('resolves the scenario Project to its connections and Server', async () => {
    const { core, close } = setup({ scenario: 'projects' });
    const { links } = await core.projects.resolve({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'production',
    });
    expect(links.map((l) => l.name).sort()).toEqual(['prod-eu', 'shop-prod']);
    expect(links.find((l) => l.targetId === SAVED_SERVER_IDS.shopProd)).toMatchObject({
      applet: 'shared',
      kind: 'server',
    });
    close();
  });

  it('removes the links of a deleted connection and announces it', async () => {
    const { core, close } = setup({ scenario: 'projects' });
    const events = record(core, ['projects.changed']);
    await core.connections.delete({ id: ids.prodEu });
    expect(events.map((e) => e.payload)).toEqual([{ projectId: PROJECT_IDS.shop, reason: 'links' }]);
    const { links } = await core.projects.resolve({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'production',
    });
    expect(links.map((l) => l.name)).toEqual(['shop-prod']);
    close();
  });

  it("removes an environment's links with the environment", async () => {
    const { mock, core, close } = setup({ scenario: 'projects' });
    const { environments } = await core.projects.get({ projectId: PROJECT_IDS.shop });
    const events = record(core, ['projects.changed']);
    await core.projects.update({
      projectId: PROJECT_IDS.shop,
      patch: { environments: environments.filter((e) => e.key !== 'production') },
    });
    expect(mock.state.projectLinks.some((l) => l.environmentKey === 'production')).toBe(false);
    expect(events.map((e) => e.payload.reason).sort()).toEqual(['links', 'record']);
    close();
  });

  it('removes a Project and its links, never its file', async () => {
    const { mock, core, close } = setup({ scenario: 'projects' });
    const events = record(core, ['projects.changed']);
    await core.projects.remove({ projectId: PROJECT_IDS.shop });
    expect(mock.state.projectLinks.filter((l) => l.projectId === PROJECT_IDS.shop)).toEqual([]);
    expect(events.map((e) => e.payload)).toEqual([{ projectId: PROJECT_IDS.shop, reason: 'removed' }]);
    await expect(core.projects.remove({ projectId: PROJECT_IDS.shop })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect((await core.projects.create({ rootPath: SHOP })).fileState).toBe('ok');
    close();
  });

  it('keeps Projects, links and written files across a reload, per scenario', async () => {
    const storage = memoryStorage();
    const first = setup({ storage });
    const blog = await first.core.projects.create({ rootPath: BLOG });
    await first.core.projects.writeFile({ projectId: blog.id });
    await first.core.projects.link({
      projectId: blog.id,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: ids.localSqlite,
    });
    first.close();
    const second = setup({ storage });
    expect(await second.core.projects.get({ projectId: blog.id })).toMatchObject({ fileState: 'ok' });
    expect(
      (await second.core.projects.resolve({ projectId: blog.id, environmentKey: 'local' })).links,
    ).toHaveLength(1);
    second.close();
    const other = setup({ storage, scenario: 'empty' });
    expect(await other.core.projects.list()).toEqual([]);
    other.close();
  });

  it('drops links whose target is gone when it loads, as the core does at start-up', async () => {
    const storage = memoryStorage();
    const first = setup({ storage });
    const project = await first.core.projects.create({ rootPath: BLOG });
    // Connections aren't persisted by the mock, so a copy of a fixture one is gone after a reload.
    const connection = await first.core.connections.duplicate({ id: ids.localSqlite });
    await first.core.projects.link({
      projectId: project.id,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: connection.id,
    });
    first.close();
    const second = setup({ storage });
    expect(second.mock.state.projectLinks).toEqual([]);
    second.close();
  });
});
