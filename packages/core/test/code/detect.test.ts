import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { defaultSettings } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { detectCode } from '#core/applets/code/detect';
import { grantProjectFolder } from '../runtime/fakes';
import { hasPhp } from './php';
import { FIXTURES, useCore } from './core';

// code.detect (run-code design §5, §10).

const start = useCore();

describe.skipIf(!hasPhp())('detectCode with php installed', () => {
  it('finds php, Laravel in the laravel fixture and not in the plain one', async () => {
    const laravel = await detectCode(path.join(FIXTURES, 'laravel'), defaultSettings());
    expect(laravel.php?.version).toMatch(/^8\.\d+/);
    expect(laravel.laravel).toBe(true);
    expect(laravel.dockerServices).toEqual([]);
    expect((await detectCode(path.join(FIXTURES, 'plain'), defaultSettings())).laravel).toBe(false);
  });
});

describe('detectCode', () => {
  it('reports nothing about a folder for a global run or an empty folder', async () => {
    const { folder } = start();
    for (const dir of [null, folder()]) {
      const found = await detectCode(dir, defaultSettings());
      expect(found.laravel).toBe(false);
      expect(found.dockerServices).toEqual([]);
    }
  });

  it('rejects TOOL_NOT_FOUND for a code.phpBinary that does not run', async () => {
    await expect(
      detectCode(null, { ...defaultSettings(), 'code.phpBinary': '/no/such/php' }),
    ).rejects.toMatchObject({ code: 'TOOL_NOT_FOUND' });
  });

  it('gives no services for a broken Compose file', async () => {
    const { folder } = start();
    const dir = folder();
    writeFileSync(path.join(dir, 'compose.yaml'), 'services: [this is not valid');
    expect((await detectCode(dir, defaultSettings())).dockerServices).toEqual([]);
  });
});

describe('code.detect and code.classNames through the core', () => {
  it('detects a Project, a folder or nothing; NOT_FOUND for an unknown Project', async () => {
    const { client, folder } = start();
    const root = folder();
    mkdirSync(path.join(root, 'app'));
    writeFileSync(
      path.join(root, 'composer.json'),
      JSON.stringify({ require: { 'laravel/framework': '^12' }, autoload: { 'psr-4': { 'App\\': 'app/' } } }),
    );
    writeFileSync(path.join(root, 'app', 'Thing.php'), '<?php');
    const project = await client.projects.create({ rootPath: root });
    expect((await client.code.detect({ projectId: project.id })).laravel).toBe(true);
    expect((await client.code.detect({ path: root })).laravel).toBe(true);
    expect((await client.code.detect({})).laravel).toBe(false);
    await expect(client.code.detect({ projectId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(client.code.detect({ path: 'relative' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(await client.code.classNames({ projectId: project.id })).toEqual(['App\\Thing']);
    await expect(client.code.classNames({ projectId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('code.detect({ path })', () => {
  it('needs a project grant for the folder, and checks it every time', async () => {
    const { client, folder, store } = start();
    const root = folder(false);
    writeFileSync(
      path.join(root, 'composer.json'),
      JSON.stringify({ require: { 'laravel/framework': '^12' } }),
    );
    const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };
    await expect(client.code.detect({ path: root })).rejects.toMatchObject(notChosen);
    grantProjectFolder(store, root);
    expect((await client.code.detect({ path: root })).laravel).toBe(true);
    store.savedPathGrants.remove('project', realpathSync(root));
    await expect(client.code.detect({ path: root })).rejects.toMatchObject(notChosen);
  });

  it('needs none for a Project, whose stored root is trusted', async () => {
    const { client, folder, store } = start();
    const root = folder();
    const project = await client.projects.create({ rootPath: root });
    store.savedPathGrants.remove('project', realpathSync(root));
    await expect(client.code.detect({ projectId: project.id })).resolves.toMatchObject({ laravel: false });
  });
});
