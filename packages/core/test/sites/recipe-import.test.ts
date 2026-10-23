import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { detectSite, processTemplates } from '#core/applets/sites/detect';
import { importComposer } from '#core/applets/sites/recipe/import/composer';
import { importDdev } from '#core/applets/sites/recipe/import/ddev';
import { importHerd } from '#core/applets/sites/recipe/import/herd';
import { importLerd } from '#core/applets/sites/recipe/import/lerd';
import { importMise, importToolVersions } from '#core/applets/sites/recipe/import/node';
import { importSail, readCompose } from '#core/applets/sites/recipe/import/sail';

// Local sites design §10.2 and plan §3.1.3 (WP 13.8): each importer reads one file of the folder, never runs it, and
// maps what it can onto the `sites` section. What it can't map is skipped with a reason code, and a file that is too
// big, a link or malformed is a skipped source, never an error.

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'import');
const fixture = (name: string): string => readFileSync(path.join(FIXTURES, name), 'utf8');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folderWith(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'suite-sites-import-'));
  dirs.push(root);
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return root;
}

const json = (value: unknown): string => JSON.stringify(value, null, 2);

/** A Laravel 12 folder with Vite and npm, its composer.json the skeleton's with `scripts` changed by `scripts`. */
function laravel(scripts?: Record<string, unknown>, extra: Record<string, string> = {}): string {
  const composer = JSON.parse(fixture('laravel-12.composer.json')) as Record<string, unknown>;
  if (scripts) composer['scripts'] = scripts;
  return folderWith({
    artisan: '<?php',
    'composer.json': json(composer),
    'package.json': json({
      scripts: { dev: 'vite', build: 'vite build' },
      devDependencies: { vite: '^7.0' },
    }),
    'package-lock.json': '{}',
    'public/index.php': '<?php',
    ...extra,
  });
}

const detectedIn = async (root: string) => processTemplates(await detectSite(root), 'linux');

const WEB = ['{php}', 'artisan', 'serve', '--host=127.0.0.1', '--port={port}', '--no-interaction'];
const VITE = ['{pm}', 'run', 'dev', '--', '--host', '127.0.0.1', '--port', '{port}', '--strictPort'];

describe('composer.json', () => {
  it("splits Laravel 12's dev line into web, queue and vite, and skips pail", async () => {
    const root = laravel();
    const imported = await importComposer(root, await detectedIn(root));
    expect(imported).toMatchObject({ kind: 'composer', file: 'composer.json' });
    expect(imported?.section.processes).toEqual({
      web: { run: WEB, port: true },
      queue: { run: ['{php}', 'artisan', 'queue:listen', '--tries=1'] },
      vite: { run: VITE, port: true },
    });
    expect(imported?.skipped).toContain('scripts.dev.pail: appLog');
  });

  it('skips a command run through npx or bunx (downloads) and one that needs a shell (needsShell)', async () => {
    const root = laravel({
      dev: [
        'npx concurrently "php artisan serve" "npx vite" "bunx tailwindcss --watch" "php artisan migrate && php artisan queue:work" "php artisan reverb:start > reverb.log" --names=server,vite,css,queue,reverb',
      ],
    });
    const imported = await importComposer(root, await detectedIn(root));
    expect(imported?.section.processes).toEqual({ web: { run: WEB, port: true } });
    expect(imported?.skipped).toEqual([
      'scripts.dev.vite: downloads',
      'scripts.dev.css: downloads',
      'scripts.dev.queue: needsShell',
      'scripts.dev.reverb: needsShell',
    ]);
  });

  it('keeps a named command it has no rule for, with php and the package manager as placeholders', async () => {
    const root = laravel({
      dev: 'concurrently -k -c red,blue "php artisan reverb:start --debug" \'pnpm run watch:css\' -n reverb,css',
    });
    const imported = await importComposer(root, await detectedIn(root));
    expect(imported?.section.processes).toEqual({
      reverb: { run: ['{php}', 'artisan', 'reverb:start', '--debug'] },
      css: { run: ['{pm}', 'run', 'watch:css'] },
    });
  });

  it("takes setup's argv-clean steps and build, and skips the run's own steps", async () => {
    const root = laravel({
      setup: [
        'composer install',
        "@php -r \"file_exists('.env') || copy('.env.example', '.env');\"",
        '@php artisan key:generate',
        '@php artisan migrate --force',
        '@php artisan storage:link',
        '@composer dump-autoload',
        'App\\Setup::run',
        'npm install',
        'npm run build',
      ],
    });
    const imported = await importComposer(root, await detectedIn(root));
    expect(imported?.section.branch).toEqual({
      setup: [['{php}', 'artisan', 'storage:link']],
      build: [['{pm}', 'run', 'build']],
    });
    expect(imported?.skipped).toEqual([
      'scripts.setup.composer: runStep',
      'scripts.setup.php: runStep',
      'scripts.setup.key:generate: runStep',
      'scripts.setup.migrate: runStep',
      'scripts.setup.composer: composerOnly',
      'scripts.setup.App\\Setup::run: composerOnly',
      'scripts.setup.npm: runStep',
    ]);
  });

  it("maps Laravel 12's own setup to a build step alone", async () => {
    const root = laravel();
    const imported = await importComposer(root, await detectedIn(root));
    expect(imported?.section.branch).toEqual({ build: [['{pm}', 'run', 'build']] });
  });

  it('serves with artisan only where detection does: a folder without artisan isn’t Laravel', async () => {
    const root = folderWith({
      'composer.json': json({ scripts: { dev: 'npx concurrently "php artisan serve" --names=server' } }),
      'public/index.php': '<?php',
    });
    const imported = await importComposer(root, await detectedIn(root));
    expect(imported?.section).toEqual({});
    expect(imported?.skipped).toEqual(['scripts.dev.serve: unknown']);
  });

  it('is no source without composer.json or its scripts, and a skipped one when it is malformed', async () => {
    expect(await importComposer(folderWith({}), [])).toBeNull();
    expect(await importComposer(folderWith({ 'composer.json': json({ name: 'a/b' }) }), [])).toBeNull();
    expect(await importComposer(folderWith({ 'composer.json': '{ "scripts": ' }), [])).toEqual({
      kind: 'composer',
      file: 'composer.json',
      section: {},
      skipped: ['composer.json: invalid'],
    });
  });
});

describe('herd.yml', () => {
  it('gives php as a constraint and only the services the compose file has', async () => {
    const root = folderWith({ 'herd.yml': fixture('herd.yml') });
    expect(await importHerd(root, ['mysql', 'redis', 'mailpit'])).toEqual({
      kind: 'herd',
      file: 'herd.yml',
      section: { php: '8.3.*', services: { start: ['mysql', 'redis'] } },
      skipped: ['services.meilisearch: herdService'],
    });
  });

  it('skips every service without a compose file', async () => {
    const root = folderWith({ 'herd.yml': fixture('herd.yml') });
    expect((await importHerd(root, []))?.skipped).toEqual([
      'services.mysql: herdService',
      'services.redis: herdService',
      'services.meilisearch: herdService',
    ]);
  });
});

describe('.lerd.yaml', () => {
  it('gives php, node and the workers it knows, with schedule started by hand', async () => {
    const root = folderWith({ '.lerd.yaml': fixture('lerd.yaml') });
    expect(await importLerd(root)).toEqual({
      kind: 'lerd',
      file: '.lerd.yaml',
      section: {
        php: '8.4.*',
        node: '22',
        processes: {
          queue: { run: ['{php}', 'artisan', 'queue:work'] },
          schedule: { run: ['{php}', 'artisan', 'schedule:work'], start: 'manual' },
          horizon: { run: ['{php}', 'artisan', 'horizon'] },
          reverb: { run: ['{php}', 'artisan', 'reverb:start'] },
        },
      },
      skipped: ['workers.stripe: unknown'],
    });
  });
});

describe("Sail's compose file", () => {
  it('gives the file, every service but the app, and php from the runtime folder', async () => {
    const root = folderWith({
      'composer.json': fixture('laravel-12.composer.json'),
      'docker-compose.yml': fixture('sail.docker-compose.yml'),
    });
    const compose = await readCompose(root);
    expect(compose).toMatchObject({ file: 'docker-compose.yml' });
    expect(await importSail(root, compose)).toEqual({
      kind: 'sail',
      file: 'docker-compose.yml',
      section: {
        php: '8.4.*',
        services: { compose: 'docker-compose.yml', start: ['mysql', 'redis', 'mailpit'] },
      },
      skipped: [],
    });
  });

  it('is no source when composer.json doesn’t require Sail', async () => {
    const root = folderWith({
      'composer.json': json({ require: { 'laravel/framework': '^12.0' } }),
      'docker-compose.yml': fixture('sail.docker-compose.yml'),
    });
    expect(await importSail(root, await readCompose(root))).toBeNull();
  });
});

describe('.ddev/config.yaml', () => {
  it("gives php and skips DDEV's database", async () => {
    const root = folderWith({ '.ddev/config.yaml': fixture('ddev.config.yaml') });
    expect(await importDdev(root)).toEqual({
      kind: 'ddev',
      file: '.ddev/config.yaml',
      section: { php: '8.3.*' },
      skipped: ['database: ddevDatabase'],
    });
  });
});

describe('Node versions', () => {
  it("reads mise.toml's [tools] node", async () => {
    const root = folderWith({
      'mise.toml': '[env]\nNODE_ENV = "development"\n\n[tools]\npython = "3.12"\nnode = "22.11.0" # LTS\n',
    });
    expect(await importMise(root)).toEqual({
      kind: 'mise',
      file: 'mise.toml',
      section: { node: '22.11.0' },
      skipped: [],
    });
    expect(await importMise(folderWith({ 'mise.toml': '[tools]\nnode = ["20", "18"]\n' }))).toMatchObject({
      section: { node: '20' },
    });
    expect(await importMise(folderWith({ 'mise.toml': '[env]\nnode = "22"\n' }))).toBeNull();
  });

  it(".tool-versions' nodejs", async () => {
    const root = folderWith({ '.tool-versions': '# pinned\nphp 8.3.0\nnodejs 20.11.1 18.19.0\n' });
    expect(await importToolVersions(root)).toEqual({
      kind: 'toolVersions',
      file: '.tool-versions',
      section: { node: '20.11.1' },
      skipped: [],
    });
  });
});

describe('a file it can’t use', () => {
  it('is skipped when it is over 1 MB, a link or malformed YAML, and never throws', async () => {
    const big = folderWith({ 'herd.yml': `php: '8.3'\n# ${'x'.repeat(2 * 1024 * 1024)}\n` });
    expect(await importHerd(big, [])).toEqual({
      kind: 'herd',
      file: 'herd.yml',
      section: {},
      skipped: ['herd.yml: unreadable'],
    });

    const linked = folderWith({ 'elsewhere.yaml': fixture('lerd.yaml') });
    symlinkSync(path.join(linked, 'elsewhere.yaml'), path.join(linked, '.lerd.yaml'));
    expect((await importLerd(linked))?.skipped).toEqual(['.lerd.yaml: unreadable']);

    const duplicated = folderWith({ '.lerd.yaml': 'php_version: "8.3"\nphp_version: "8.4"\n' });
    expect((await importLerd(duplicated))?.skipped).toEqual(['.lerd.yaml: invalid']);

    const broken = folderWith({ '.ddev/config.yaml': 'name: shop\n  php_version: [8.3\n' });
    expect((await importDdev(broken))?.skipped).toEqual(['.ddev/config.yaml: invalid']);
  });

  it('is skipped when its aliases would expand past the cap', async () => {
    const lines = ['a: &a ["x","x","x","x","x","x","x","x","x","x"]'];
    for (let level = 1; level <= 6; level++) {
      const previous = String.fromCharCode(96 + level);
      const name = String.fromCharCode(97 + level);
      lines.push(`${name}: &${name} [${Array.from({ length: 10 }, () => `*${previous}`).join(',')}]`);
    }
    lines.push('php: "8.3"');
    const root = folderWith({ 'herd.yml': lines.join('\n') });
    expect((await importHerd(root, []))?.skipped).toEqual(['herd.yml: invalid']);
  });
});
