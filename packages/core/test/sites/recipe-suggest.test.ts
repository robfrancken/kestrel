import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SitesRecipeSuggestionSchema } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { detectSite, processTemplates } from '#core/applets/sites/detect';
import { suggestRecipe } from '#core/applets/sites/recipe/suggest';
import type { SiteProcessSetting } from '#core/store/types';

// Local sites design §10.2 and plan §3.1.3 (WP 13.8): sites.recipe.suggest puts what detection, the user's own
// processes and the project's tool files say into one section, key by key: the user's own first, then the project's
// files, then detection. Each source names the keys it filled; a value the section refuses is skipped, never sent.

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'import');
const fixture = (name: string): string => readFileSync(path.join(FIXTURES, name), 'utf8');

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folderWith(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'suite-sites-suggest-'));
  dirs.push(root);
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return root;
}

const laravel = (extra: Record<string, string> = {}) =>
  folderWith({
    artisan: '<?php',
    'composer.json': fixture('laravel-12.composer.json'),
    'package.json': JSON.stringify({ scripts: { dev: 'vite' }, devDependencies: { vite: '^7.0' } }),
    'package-lock.json': '{}',
    'public/index.php': '<?php',
    ...extra,
  });

const own = (run: string[], extra: Partial<SiteProcessSetting> = {}): SiteProcessSetting => ({
  enabled: true,
  preferredPort: null,
  run,
  ...extra,
});

async function suggest(root: string, personal: Record<string, SiteProcessSetting> = {}) {
  const suggestion = await suggestRecipe(root, processTemplates(await detectSite(root), 'linux'), personal);
  // What the core answers is what the contract allows.
  expect(SitesRecipeSuggestionSchema.safeParse(suggestion).success).toBe(true);
  return suggestion;
}

describe('suggestRecipe', () => {
  it('takes the user’s own first, then composer.json, then detection, and names what each filled', async () => {
    const root = laravel();
    const suggestion = await suggest(root, {
      worker: own(['php', 'worker.php']),
      web: { enabled: true, preferredPort: 8200 },
    });
    expect(suggestion.section.processes).toEqual({
      worker: { run: ['php', 'worker.php'] },
      web: {
        run: ['{php}', 'artisan', 'serve', '--host=127.0.0.1', '--port={port}', '--no-interaction'],
        port: true,
      },
      queue: { run: ['{php}', 'artisan', 'queue:listen', '--tries=1'] },
      vite: {
        run: ['{pm}', 'run', 'dev', '--', '--host', '127.0.0.1', '--port', '{port}', '--strictPort'],
        port: true,
      },
      schedule: { run: ['{php}', 'artisan', 'schedule:work'], start: 'manual' },
    });
    expect(suggestion.section.branch).toEqual({ build: [['{pm}', 'run', 'build']] });
    expect(suggestion.sources).toEqual([
      { kind: 'personal', file: null, used: ['processes.worker'], skipped: [] },
      {
        kind: 'composer',
        file: 'composer.json',
        used: ['processes.web', 'processes.queue', 'processes.vite', 'branch.build'],
        skipped: expect.arrayContaining([
          'scripts.dev.pail: appLog',
          'scripts.setup.migrate: runStep',
        ]) as string[],
      },
      { kind: 'detected', file: null, used: ['processes.schedule'], skipped: [] },
    ]);
  });

  it('writes nothing to the folder', async () => {
    const root = laravel();
    const before = readdirSync(root).sort();
    await suggest(root);
    expect(readdirSync(root).sort()).toEqual(before);
  });

  it('keeps the first tool’s php: herd.yml before .lerd.yaml, Sail and DDEV', async () => {
    const root = laravel({
      'herd.yml': fixture('herd.yml'),
      '.lerd.yaml': fixture('lerd.yaml'),
      'docker-compose.yml': fixture('sail.docker-compose.yml'),
      '.ddev/config.yaml': fixture('ddev.config.yaml'),
    });
    const { section, sources } = await suggest(root);
    expect(section.php).toBe('8.3.*');
    expect(section.node).toBe('22');
    // Herd's services the compose file has, then Sail's: each named once.
    expect(section.services).toEqual({ start: ['mysql', 'redis', 'mailpit'], compose: 'docker-compose.yml' });
    const usedBy = Object.fromEntries(sources.map((source) => [source.kind, source.used]));
    expect(usedBy['herd']).toEqual(['php', 'services.start']);
    // composer.json's queue comes first; detection's schedule comes after .lerd.yaml's.
    expect(usedBy['lerd']).toEqual(['node', 'processes.schedule', 'processes.horizon', 'processes.reverb']);
    expect(usedBy['sail']).toEqual(['services.compose', 'services.start']);
    expect(usedBy['ddev']).toEqual([]);
    expect(sources.find((source) => source.kind === 'ddev')?.skipped).toEqual(['database: ddevDatabase']);
  });

  it('skips a value the section refuses, naming its key', async () => {
    const root = folderWith({
      'public/index.php': '<?php',
      'mise.toml': '[tools]\nnode = "lts"\n',
      '.tool-versions': 'nodejs 20.11.1\n',
    });
    const { section, sources } = await suggest(root);
    expect(section.node).toBe('20.11.1');
    expect(sources.find((source) => source.kind === 'mise')).toEqual({
      kind: 'mise',
      file: 'mise.toml',
      used: [],
      skipped: ['node: invalid'],
    });
  });

  it('stops at the section’s 16 processes', async () => {
    const personal = Object.fromEntries(
      Array.from({ length: 16 }, (_, index) => [`own-${index}`, own(['php', `w${index}.php`])]),
    );
    const { section, sources } = await suggest(laravel(), personal);
    expect(Object.keys(section.processes ?? {})).toHaveLength(16);
    expect(sources.find((source) => source.kind === 'composer')?.skipped).toEqual(
      expect.arrayContaining(['processes.web: invalid', 'processes.queue: invalid']) as string[],
    );
  });

  it('gives detection alone for a plain folder, and nothing for an empty one', async () => {
    const plain = await suggest(folderWith({ 'public/index.php': '<?php' }));
    expect(plain).toEqual({
      section: {
        processes: { web: { run: ['{php}', '-S', '127.0.0.1:{port}', '-t', 'public'], port: true } },
      },
      sources: [{ kind: 'detected', file: null, used: ['processes.web'], skipped: [] }],
    });
    expect(await suggest(folderWith({}))).toEqual({ section: {}, sources: [] });
  });
});
