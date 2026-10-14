import { describe, expect, it } from 'vitest';

import { PROJECT_IDS, SAVED_SERVER_IDS } from '#mock-core/testing';
import { record, setup } from '../helpers';

const SHOP = PROJECT_IDS.shop;

describe('code.environments', () => {
  it('lists each environment’s target from the project file, or the local default', async () => {
    const { core, close } = setup({ scenario: 'code' });
    expect(await core.code.environments.list({ projectId: SHOP })).toEqual([
      {
        environmentKey: 'local',
        settings: { target: 'docker', service: 'laravel.test', path: '/var/www/html' },
        source: 'file',
        serverName: null,
        problem: null,
      },
      {
        environmentKey: 'staging',
        settings: { target: 'local' },
        source: 'default',
        serverName: null,
        problem: null,
      },
      {
        environmentKey: 'production',
        settings: { target: 'server', path: '/var/www/shop/current' },
        source: 'file',
        serverName: 'shop-prod',
        problem: null,
      },
    ]);
    await expect(core.code.environments.list({ projectId: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    close();
  });

  it('reports noServer, severalServers, unsupportedTarget, invalidSection and folderMissing', async () => {
    const { core, mock, close } = setup({ scenario: 'code' });
    const problem = async (projectId: string, key: string) =>
      (await core.code.environments.list({ projectId })).find((e) => e.environmentKey === key)?.problem;

    await core.code.environments.save({
      projectId: SHOP,
      environmentKey: 'staging',
      settings: { target: 'server', path: '/srv/shop' },
    });
    expect(await problem(SHOP, 'staging')).toBe('noServer');

    const second = await core.servers.create({
      draft: {
        ...mock.state.savedServers.get(SAVED_SERVER_IDS.shopProd)!,
        name: 'shop-prod-2',
        id: undefined,
      } as never,
    });
    await core.projects.link({
      projectId: SHOP,
      environmentKey: 'production',
      applet: 'shared',
      kind: 'server',
      targetId: second.id,
    });
    expect(await problem(SHOP, 'production')).toBe('severalServers');

    await core.code.environments.save({
      projectId: SHOP,
      environmentKey: 'local',
      settings: { target: 'sites' },
    });
    expect(await problem(SHOP, 'local')).toBe('unsupportedTarget');

    expect(await problem(PROJECT_IDS.oldShop, 'local')).toBe('folderMissing');

    const file = mock.state.projectFiles.get('/Users/dev/Code/shop')!;
    mock.state.projectFiles.set('/Users/dev/Code/shop', {
      ...file,
      code: { environments: { local: { target: 'ftp' } } },
    });
    expect(await problem(SHOP, 'staging')).toBe('invalidSection');
    close();
  });

  it('saves an entry into the project file and tells every window', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const changes = record(core, ['projects.changed']);
    await core.code.environments.save({
      projectId: SHOP,
      environmentKey: 'staging',
      settings: { target: 'docker', service: 'app', path: '/app', composeFile: 'docker/compose.yml' },
    });
    expect(changes.map((c) => c.payload)).toEqual([{ projectId: SHOP, reason: 'file' }]);
    const staging = (await core.code.environments.list({ projectId: SHOP }))[1];
    expect(staging).toMatchObject({ source: 'file', settings: { target: 'docker', service: 'app' } });
    await core.code.environments.save({ projectId: SHOP, environmentKey: 'staging', settings: null });
    expect((await core.code.environments.list({ projectId: SHOP }))[1]?.source).toBe('default');
    close();
  });

  it('needs a readable project file and a known environment', async () => {
    const { core, close } = setup({ scenario: 'code' });
    const local = { target: 'local' } as const;
    await expect(
      core.code.environments.save({
        projectId: PROJECT_IDS.broken,
        environmentKey: 'local',
        settings: local,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      core.code.environments.save({ projectId: SHOP, environmentKey: 'qa', settings: local }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const blog = await core.projects.create({ rootPath: '/Users/dev/Code/blog' });
    const list = await core.code.environments.list({ projectId: blog.id });
    expect(list).toEqual([
      { environmentKey: 'local', settings: local, source: 'default', serverName: null, problem: null },
    ]);
    await expect(
      core.code.environments.save({ projectId: blog.id, environmentKey: 'local', settings: local }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await core.projects.writeFile({ projectId: blog.id });
    await core.code.environments.save({ projectId: blog.id, environmentKey: 'local', settings: local });
    expect((await core.code.environments.list({ projectId: blog.id }))[0]?.source).toBe('file');
    close();
  });
});
