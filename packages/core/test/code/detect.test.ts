import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { defaultSettings } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { codeRuntimes, detectCode } from '#core/applets/code/detect';
import { programApprover, type ApproveProgram } from '#core/programs/approve';
import { createMemoryStore } from '#core/store/memory';
import { fakeMain, grantProjectFolder } from '../runtime/fakes';
import { hasPhp } from './php';
import { FIXTURES, useCore } from './core';

// code.detect (run-code design §5, §10).

const start = useCore();

/** Detection finds its own php, and a missing file is never asked about (ROB-121). */
const notAsked: ApproveProgram = (use) => Promise.reject(new Error(`asked to run ${use.program}`));

describe.skipIf(!hasPhp())('detectCode with php installed', () => {
  it('finds php, Laravel in the laravel fixture and not in the plain one', async () => {
    const laravel = await detectCode(path.join(FIXTURES, 'laravel'), defaultSettings(), notAsked);
    expect(laravel.php?.version).toMatch(/^8\.\d+/);
    expect(laravel.laravel).toBe(true);
    expect(laravel.dockerServices).toEqual([]);
    expect((await detectCode(path.join(FIXTURES, 'plain'), defaultSettings(), notAsked)).laravel).toBe(false);
  });
});

describe('detectCode', () => {
  it('reports nothing about a folder for a global run or an empty folder', async () => {
    const { folder } = start();
    for (const dir of [null, folder()]) {
      const found = await detectCode(dir, defaultSettings(), notAsked);
      expect(found.laravel).toBe(false);
      expect(found.dockerServices).toEqual([]);
    }
  });

  it('rejects TOOL_NOT_FOUND for a code.phpBinary that does not run', async () => {
    await expect(
      detectCode(null, { ...defaultSettings(), 'code.phpBinary': '/no/such/php' }, notAsked),
    ).rejects.toMatchObject({ code: 'TOOL_NOT_FOUND', data: { tool: 'php' } });
  });

  // ROB-121: the code.phpBinary setting is a program the user configured, so it runs only once they approved it.
  it.skipIf(process.platform === 'win32')('the PHP setting asks before phpVersion', async () => {
    const { folder } = start();
    const php = path.join(folder(), 'php');
    writeFileSync(php, '#!/bin/sh\ntouch "$0.ran"\necho 8.3.1\n', { mode: 0o755 });
    const settings = { ...defaultSettings(), 'code.phpBinary': php };
    const store = createMemoryStore();
    const declining = fakeMain({ confirmProgram: false });
    await expect(
      detectCode(null, settings, programApprover({ windowId: 'w1' }, { store, main: declining.main })),
    ).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    expect(declining.programs).toEqual([{ windowId: 'w1', use: 'php', name: '', program: php, args: [] }]);
    expect(existsSync(`${php}.ran`)).toBe(false);

    // A decline holds until a restart (ROB-121, the security review of #115): a new core, so a new store, asks again.
    const approving = fakeMain();
    const approve = programApprover({ windowId: 'w1' }, { store: createMemoryStore(), main: approving.main });
    expect((await detectCode(null, settings, approve)).php).toEqual({ binary: php, version: '8.3.1' });
    expect(existsSync(`${php}.ran`)).toBe(true);
    await detectCode(null, settings, approve);
    expect(approving.programs).toHaveLength(1);
  });

  it('gives no services for a broken Compose file', async () => {
    const { folder } = start();
    const dir = folder();
    writeFileSync(path.join(dir, 'compose.yaml'), 'services: [this is not valid');
    expect((await detectCode(dir, defaultSettings(), notAsked)).dockerServices).toEqual([]);
  });
});

// B9: code.runtimes, the PHP picker's list: what serves sites runs code, and so does Lerd's wrapper, in its container.
describe('codeRuntimes', () => {
  it('says which runtimes run code', () => {
    const php = '/opt/homebrew/bin/php';
    expect(
      codeRuntimes([
        { binary: php, version: '8.4.3', source: 'homebrew', wrapper: null, usable: true },
        {
          binary: '/u/.local/share/lerd/bin/php',
          version: '',
          source: 'path',
          wrapper: 'lerd',
          usable: false,
        },
        { binary: '/u/shop/vendor/bin/sail', version: '', source: 'path', wrapper: 'sail', usable: false },
        { binary: '/u/bin/php', version: '', source: 'path', wrapper: 'container', usable: false },
      ]).map(({ wrapper, runsCode }) => [wrapper, runsCode]),
    ).toEqual([
      [null, true],
      ['lerd', true],
      ['sail', false],
      ['container', false],
    ]);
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
