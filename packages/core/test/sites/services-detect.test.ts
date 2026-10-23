import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { dockerServices, parseConfig } from '#core/containers/compose';
import { composeFileOf, sailApps } from '#core/applets/sites/services/detect';
import { fakeDocker, sailConfig } from './fakes/docker';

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
    expect(
      await composeFileOf(root, { services: { compose: 'docker/compose.yml' } }, composeDir),
    ).toMatchObject({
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
    expect(await composeFileOf(root, null, composeDir)).toMatchObject({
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
      // Review of #265 (B1): go-yaml counts a lone CR, NEL, LS and PS as line breaks too, and an explicit `?` key may
      // span lines, so an escaped one of them joins a quoted key's halves.
      ...['\r', '\u0085', '\u2028', '\u2029'].flatMap((lineBreak) => [
        `? "inc\\${lineBreak}  lude"\n: [../elsewhere/compose.yaml]\n`,
        `services:\n  app:\n    ? "ext\\${lineBreak}  ends"\n    : { file: ../elsewhere/base.yaml, service: app }\n`,
      ]),
    ]) {
      write(file, text);
      await expect(composeFileOf(root, null, composeDir), JSON.stringify(text)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    }
  });

  it('refuses a compose file that isn’t strict UTF-8: Compose would decode a UTF-16 file from its BOM', async () => {
    const { root, composeDir } = folders();
    const file = path.join(root, 'compose.yaml');
    const include = 'include:\n  - ../elsewhere/compose.yaml\n';
    const utf16le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(include, 'utf16le')]);
    const utf16be = Buffer.from(utf16le).swap16();
    const utf32le = Buffer.concat([
      Buffer.from([0xff, 0xfe, 0, 0]),
      ...[...include].map((char) => Buffer.from([char.charCodeAt(0), 0, 0, 0])),
    ]);
    for (const bytes of [
      utf16le,
      utf16be,
      utf32le,
      Buffer.from('services:\n  redis:\n    image: "redis\0"\n'),
      Buffer.from([...Buffer.from('services: {}\n# '), 0xc3, 0x28, 0x0a]),
    ]) {
      write(file, '');
      writeFileSync(file, bytes);
      await expect(composeFileOf(root, null, composeDir), bytes.toString('hex', 0, 8)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'noComposeFile' },
      });
    }
    // A UTF-8 byte-order mark is still UTF-8.
    writeFileSync(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(SERVICES)]));
    expect(await composeFileOf(root, null, composeDir)).toMatchObject({ kind: 'project' });
  });

  it('hashes the checked bytes, so a start can tell the file changed since', async () => {
    const { root, composeDir } = folders();
    const file = path.join(root, 'compose.yaml');
    write(file, SERVICES);
    const first = await composeFileOf(root, null, composeDir);
    expect(first?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect((await composeFileOf(root, null, composeDir))?.hash).toBe(first?.hash);
    write(file, SERVICES + '  mysql:\n    image: mysql:8.4\n');
    expect((await composeFileOf(root, null, composeDir))?.hash).not.toBe(first?.hash);
  });

  it('says whether the file names env_file:, which an older Compose reads before {brand} can check it', async () => {
    const { root, composeDir } = folders();
    write(path.join(root, 'compose.yaml'), SERVICES);
    expect(await composeFileOf(root, null, composeDir)).toMatchObject({ envFiles: false });
    write(path.join(root, 'compose.yaml'), SERVICES + '    env_file: [./redis.env]\n');
    expect(await composeFileOf(root, null, composeDir)).toMatchObject({ envFiles: true });
  });

  it.skipIf(process.platform === 'win32')(
    'refuses a project whose .env is a link out of the folder: Compose reads it to interpolate',
    async () => {
      const { root, composeDir, outside } = folders();
      write(path.join(root, 'compose.yaml'), SERVICES);
      write(path.join(outside, 'secrets.env'), 'AWS_SECRET_ACCESS_KEY=abc\n');
      symlinkSync(path.join(outside, 'secrets.env'), path.join(root, '.env'));
      await expect(composeFileOf(root, null, composeDir)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'noComposeFile' },
      });
      rmSync(path.join(root, '.env'));
      write(path.join(root, 'env', 'local.env'), 'APP_ENV=local\n');
      symlinkSync(path.join(root, 'env', 'local.env'), path.join(root, '.env'));
      expect(await composeFileOf(root, null, composeDir)).toMatchObject({ kind: 'project' });
    },
  );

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

describe('dockerServices (code.detect, review of #265)', () => {
  it('lists the services through the same checks, with the child environment and the file named', async () => {
    const { root } = folders();
    write(path.join(root, 'compose.yaml'), SERVICES);
    const docker = fakeDocker({ 'compose config --services': { stdout: 'redis\n' } });
    // The app's own variables never reach a child.
    process.env['SUITE_SERVICES_TEST'] = '1';
    try {
      expect(await dockerServices(root, { docker: '/usr/local/bin/docker', run: docker.run })).toEqual([
        'redis',
      ]);
    } finally {
      delete process.env['SUITE_SERVICES_TEST'];
    }
    const [call] = docker.calls;
    expect(call?.args).toEqual([
      'compose',
      '--project-directory',
      root,
      '-f',
      path.join(root, 'compose.yaml'),
      'config',
      '--services',
    ]);
    expect(call?.options.env?.['SUITE_SERVICES_TEST']).toBeUndefined();
    expect(call?.options.env?.['PATH']).toBeDefined();
  });

  it('never runs Compose on a file that loads others', async () => {
    const { root } = folders();
    write(path.join(root, 'compose.yaml'), 'include:\n  - ../elsewhere/compose.yaml\n');
    const docker = fakeDocker({ 'compose config --services': { stdout: 'redis\n' } });
    expect(await dockerServices(root, { docker: '/usr/local/bin/docker', run: docker.run })).toEqual([]);
    expect(docker.calls).toEqual([]);
  });
});

describe('sailApps', () => {
  it('names the services built from Sail’s runtimes: the app, which runs natively instead', () => {
    const root = '/code/shop';
    expect(sailApps(parseConfig(sailConfig(root))!, root)).toEqual(['laravel.test']);
    expect(sailApps(parseConfig(sailConfig('/code/other'))!, root)).toEqual([]);
  });
});
