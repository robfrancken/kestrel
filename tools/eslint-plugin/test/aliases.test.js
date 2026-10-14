import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { packageDir } from '../src/paths.js';
import { root, workspaceManifestDirs } from './workspace.js';

// Each package's #<name>/ prefix is defined twice: package.json "imports" for Vite, Vitest and electron-vite, and
// tsconfig.base.json "paths" for TypeScript, which adds no extensions to subpath-import targets.

/** @param {string} file repository-relative */
const readJson = (file) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));

/** @type {Record<string, string[]>} */
const paths = readJson('tsconfig.base.json').compilerOptions.paths ?? {};

const declared = workspaceManifestDirs().flatMap((dir) =>
  Object.entries(readJson(`${dir}/package.json`).imports ?? {}).map(([key, target]) => ({
    dir,
    key,
    target,
  })),
);

/**
 * tsconfig files under `dir`, repository-relative.
 * @param {string} dir
 * @returns {string[]}
 */
function tsconfigs(dir) {
  return readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory())
      return ['node_modules', 'out', 'dist'].includes(entry.name) ? [] : tsconfigs(file);
    return /^tsconfig.*\.json$/.test(entry.name) ? [file] : [];
  });
}

describe('package.json "imports" and tsconfig.base.json "paths" define the same #<name>/ prefixes', () => {
  it.each(declared)('$dir: $key', ({ dir, key, target }) => {
    const name = path.posix.basename(dir);
    expect(key, 'the prefix is the folder name').toBe(`#${name}/*`);
    expect(dir, 'only packages/* and apps/desktop have a prefix').toBe(packageDir(name));
    expect(target).toBe('./src/*');
    expect(paths[key], `tsconfig.base.json paths needs "${key}": ["./${dir}/src/*"]`).toEqual([
      `./${dir}/src/*`,
    ]);
  });

  it.each(Object.keys(paths))('tsconfig.base.json: %s', (key) => {
    const name = /^#([^/]+)\/\*$/.exec(key)?.[1];
    expect(name, 'paths holds only #<name>/* prefixes').toBeDefined();
    const dir = packageDir(name ?? '');
    expect(readJson(`${dir}/package.json`).imports?.[key], `${dir}/package.json needs "imports"`).toBe(
      './src/*',
    );
  });

  it('no tsconfig replaces the paths it inherits from tsconfig.base.json', () => {
    const replacing = workspaceManifestDirs()
      .flatMap(tsconfigs)
      .filter((file) => /"paths"\s*:/.test(readFileSync(path.join(root, file), 'utf8')));
    expect(replacing).toEqual([]);
  });
});
