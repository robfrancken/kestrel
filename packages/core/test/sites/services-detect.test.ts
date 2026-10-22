import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { parseConfig } from '#core/containers/compose';
import { composeFileOf, sailApps } from '#core/applets/sites/services/detect';
import { sailConfig } from './fakes/docker';

// Plan §3.4 and the review of #256: which compose file describes a site's services. The recipe's beats the folder's,
// which beats {brand}'s generated one. The file is the repository's: it is read only from inside the folder, never
// through a link, and one that makes Compose load other files (include:, extends:, which can name a git or OCI
// reference) is refused before `docker compose config` ever runs, since sites.services.list asks no approval.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const SERVICES = 'services:\n  redis:\n    image: redis:8\n';

function folders(): { root: string; composeDir: string; outside: string } {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-services-detect-')));
  dirs.push(base);
  const root = path.join(base, 'shop');
  const outside = path.join(base, 'elsewhere');
  mkdirSync(root);
  mkdirSync(outside);
  return { root, composeDir: path.join(base, 'data', 'sites', 'site-1', 'compose'), outside };
}

const write = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

describe('composeFileOf', () => {
  it('takes the recipe’s compose file over the folder’s', async () => {
    const { root, composeDir } = folders();
    write(path.join(root, 'compose.yaml'), SERVICES);
    write(path.join(root, 'docker', 'compose.yml'), SERVICES);
    expect(await composeFileOf(root, { services: { compose: 'docker/compose.yml' } }, composeDir)).toEqual({
      kind: 'recipe',
      file: path.join(root, 'docker', 'compose.yml'),
      shown: 'docker/compose.yml',
      sail: false,
    });
  });

  it('takes the folder’s first default name, else the generated file, else none', async () => {
    const { root, composeDir } = folders();
    expect(await composeFileOf(root, null, composeDir)).toBeNull();
    write(path.join(composeDir, 'compose.yaml'), SERVICES);
    expect(await composeFileOf(root, null, composeDir)).toEqual({
      kind: 'generated',
      file: path.join(composeDir, 'compose.yaml'),
      shown: 'compose.yaml',
      sail: false,
    });
    write(path.join(root, 'docker-compose.yml'), SERVICES);
    write(path.join(root, 'compose.yml'), SERVICES);
    expect(await composeFileOf(root, { services: {} }, composeDir)).toMatchObject({
      kind: 'project',
      file: path.join(root, 'compose.yml'),
      shown: 'compose.yml',
    });
  });

  it.skipIf(process.platform === 'win32')(
    'refuses a recipe path a link takes outside the folder, and a compose file that is a link',
    async () => {
      const { root, composeDir, outside } = folders();
      write(path.join(outside, 'compose.yml'), SERVICES);
      symlinkSync(outside, path.join(root, 'docker'));
      await expect(
        composeFileOf(root, { services: { compose: 'docker/compose.yml' } }, composeDir),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'noComposeFile' } });
      symlinkSync(path.join(outside, 'compose.yml'), path.join(root, 'compose.yaml'));
      await expect(composeFileOf(root, null, composeDir)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'noComposeFile' },
      });
    },
  );

  it('refuses a recipe compose file that is not there', async () => {
    const { root, composeDir } = folders();
    await expect(
      composeFileOf(root, { services: { compose: 'docker/compose.yml' } }, composeDir),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'noComposeFile' } });
  });

  it('refuses a compose file that makes Compose load other files, however it is written', async () => {
    const { root, composeDir } = folders();
    const file = path.join(root, 'compose.yaml');
    for (const text of [
      'include:\n  - ../elsewhere/compose.yaml\n' + SERVICES,
      'include:\n  - oci://registry.example.com/stack:latest\n',
      '{"include": ["git@github.com:someone/stack.git"]}',
      'services:\n  app:\n    extends:\n      file: https://example.com/base.yaml\n      service: app\n',
      '"\\x69nclude":\n  - ../elsewhere/compose.yaml\n',
      '"inc\\\n  lude":\n  - ../elsewhere/compose.yaml\n',
      '? !!binary aW5jbHVkZQ==\n: [../elsewhere/compose.yaml]\n',
      '%TAG !x! tag:yaml.org,2002:\n---\n!x!str include: [../elsewhere/compose.yaml]\n',
    ]) {
      write(file, text);
      await expect(composeFileOf(root, null, composeDir), text).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    }
  });

  it('recognises a Sail project by composer.json and Sail’s runtimes in the compose file', async () => {
    const { root, composeDir } = folders();
    write(
      path.join(root, 'docker-compose.yml'),
      "services:\n  laravel.test:\n    build:\n      context: './vendor/laravel/sail/runtimes/8.4'\n" +
        SERVICES,
    );
    expect(await composeFileOf(root, null, composeDir)).toMatchObject({ sail: false });
    write(path.join(root, 'composer.json'), JSON.stringify({ 'require-dev': { 'laravel/sail': '^1.41' } }));
    expect(await composeFileOf(root, null, composeDir)).toMatchObject({ kind: 'project', sail: true });
  });
});

describe('sailApps', () => {
  it('names the services built from Sail’s runtimes: the app, which runs natively instead', () => {
    const root = '/code/shop';
    expect(sailApps(parseConfig(sailConfig(root))!, root)).toEqual(['laravel.test']);
    expect(sailApps(parseConfig(sailConfig('/code/other'))!, root)).toEqual([]);
  });
});
