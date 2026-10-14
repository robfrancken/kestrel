import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The repository root. */
export const root = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Directories, relative to the repo root, that hold a workspace manifest — mirroring the
 * `packages` globs in pnpm-workspace.yaml.
 * @returns {string[]}
 */
export function workspaceManifestDirs() {
  const dirs = [];
  for (const group of ['apps', 'packages', 'tools']) {
    for (const entry of readdirSync(path.join(root, group), { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(`${group}/${entry.name}`);
    }
  }
  dirs.push('test/env');
  return dirs;
}
