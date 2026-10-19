import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import unitConfig from '../../vitest.config.ts';
import { turboArgs, turboEnv } from '../turbo.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const turboScript = fileURLToPath(new URL('../turbo.mjs', import.meta.url));
const readJson = (/** @type {string} */ file) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));
const rootScripts = readJson('package.json').scripts;

/** The workspace package folders, from the `packages` globs in pnpm-workspace.yaml (`dir/*` or a plain folder). */
function workspaceDirs() {
  const yaml = readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8');
  const block = /^packages:\n((?:\s+- .+\n)+)/m.exec(yaml)?.[1] ?? '';
  return [...block.matchAll(/- (\S+)/g)].flatMap(([, glob]) => {
    if (!glob?.endsWith('/*')) return [glob];
    const parent = glob.slice(0, -2);
    return readdirSync(path.join(root, parent), { withFileTypes: true })
      .filter(
        (entry) => entry.isDirectory() && existsSync(path.join(root, parent, entry.name, 'package.json')),
      )
      .map((entry) => `${parent}/${entry.name}`);
  });
}

describe('scripts/turbo.mjs', () => {
  it('runs four tasks at once by default and SUITE_CHECK_JOBS at once when set', () => {
    expect(turboArgs(['run', 'lint'], undefined)).toEqual(['run', 'lint', '--concurrency=4']);
    expect(turboArgs(['run', 'lint'], 2)).toEqual(['run', 'lint', '--concurrency=2']);
  });

  it('keeps a concurrency the arguments set, and puts its own before the arguments for the tasks', () => {
    expect(turboArgs(['run', 'test', '--concurrency=1', '--force'], 2)).toEqual([
      'run',
      'test',
      '--concurrency=1',
      '--force',
    ]);
    expect(turboArgs(['run', 'test', '--concurrency', '1'], 2)).toEqual([
      'run',
      'test',
      '--concurrency',
      '1',
    ]);
    expect(turboArgs(['run', 'test', '--', '--concurrency=9'], 2)).toEqual([
      'run',
      'test',
      '--concurrency=2',
      '--',
      '--concurrency=9',
    ]);
  });

  it('turns telemetry off', () => {
    expect(turboEnv({ PATH: '/bin' })).toEqual({ PATH: '/bin', TURBO_TELEMETRY_DISABLED: '1' });
  });

  it('fails fast on an invalid SUITE_CHECK_JOBS, before running turbo', () => {
    const result = spawnSync(process.execPath, [turboScript, 'run', 'lint'], {
      encoding: 'utf8',
      env: { ...process.env, SUITE_CHECK_JOBS: 'abc' },
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr.trim()).toBe(
      'SUITE_CHECK_JOBS must be a whole number of 1 or more, such as 2 (got "abc").',
    );
  });
});

describe('turbo.json', () => {
  // turbo.json is JSONC; its comments are whole lines.
  const config = JSON.parse(readFileSync(path.join(root, 'turbo.json'), 'utf8').replace(/^\s*\/\/.*$/gm, ''));

  it('keeps the cache local: no remote cache, no update check, the shared worktree cache', () => {
    expect(config.remoteCache).toEqual({ enabled: false });
    expect(config.noUpdateNotifier).toBe(true);
    expect(config).not.toHaveProperty('cacheDir');
  });
});

describe('the cached checks cover every package', () => {
  const dirs = workspaceDirs();

  it.each(dirs)('%s has typecheck, lint and test scripts for turbo', (dir) => {
    const { scripts = {} } = readJson(`${dir}/package.json`);
    expect(scripts.typecheck).toMatch(/\btsc\b/);
    expect(scripts.lint).toBe('eslint .');
    expect(scripts.test).toMatch(/^vitest run --root \.\.\/\.\. --project \S+$/);
  });

  it('pnpm lint lints at the root only what no package lints', () => {
    const ignored = [...rootScripts['lint:root'].matchAll(/--ignore-pattern "([^"]+)\/\*\*"/g)].map(
      ([, dir]) => dir,
    );
    const covered = (/** @type {string} */ dir) => ignored.some((i) => dir === i || dir.startsWith(`${i}/`));
    expect(dirs.filter((dir) => !covered(dir))).toEqual([]);
    expect(ignored.filter((i) => !dirs.some((dir) => dir === i || dir.startsWith(`${i}/`)))).toEqual([]);
  });

  it('every Vitest project runs in a package’s test script or in test:root', () => {
    for (const project of unitConfig.test.projects) {
      const dir = typeof project === 'string' ? project : project.test.root;
      if (dirs.includes(dir)) {
        const script = readJson(`${dir}/package.json`).scripts.test;
        if (typeof project !== 'string')
          expect(script).toBe(`vitest run --root ../.. --project ${project.test.name}`);
      } else {
        expect(rootScripts['test:root'], dir).toContain(`--project ${project.test.name}`);
      }
    }
  });
});

describe('checks that depend on outside state never go through turbo', () => {
  it.each([
    'test:e2e',
    'test:integration',
    'test:electron',
    'test:packaged',
    'test:egress',
    'licenses:check',
    'deps:audit',
    'test:env:up',
    'test:env:down',
    'test:env:status',
    'test:env:check',
    'test:env:swap-host-key',
  ])('%s', (name) => {
    expect(rootScripts[name]).toBeDefined();
    expect(rootScripts[name].replace('pnpm build', '')).not.toMatch(/turbo/);
  });
});
