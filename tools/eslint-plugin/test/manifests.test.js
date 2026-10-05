import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ALLOWED_DEPENDENCIES, IMPORTABLE_ANYWHERE } from '../src/policy.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Workspace tooling (spec 05-work-plan.md §4) that is not a `packages/*` architecture package and
 * has no entry in ALLOWED_DEPENDENCIES: handled explicitly rather than failing the lookup below.
 */
const NOT_IN_POLICY = new Set(['eslint-plugin', 'test-env']);

/**
 * Directories, relative to the repo root, that hold a workspace manifest — mirroring the
 * `packages` globs in pnpm-workspace.yaml.
 * @returns {string[]}
 */
function workspaceManifestDirs() {
  const dirs = [];
  for (const group of ['apps', 'packages', 'tools']) {
    for (const entry of readdirSync(path.join(root, group), { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.push(`${group}/${entry.name}`);
    }
  }
  dirs.push('test/env');
  return dirs;
}

describe('every workspace manifest only depends on @suite/* packages the boundary policy allows (spec 01 §3.1)', () => {
  for (const dir of workspaceManifestDirs()) {
    const manifestPath = path.join(root, dir, 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const scopedName = /** @type {string} */ (manifest.name);
    const match = /^@suite\/(.+)$/.exec(scopedName);
    const ownName = match?.[1] ?? scopedName;

    it(`${dir} (${scopedName})`, () => {
      if (NOT_IN_POLICY.has(ownName)) return;

      const allowed = ALLOWED_DEPENDENCIES[ownName];
      expect(allowed, `${scopedName} has no entry in tools/eslint-plugin/src/policy.js`).toBeDefined();

      const declared = { ...manifest.dependencies, ...manifest.devDependencies };
      for (const depName of Object.keys(declared)) {
        if (!depName.startsWith('@suite/')) continue;
        const to = depName.slice('@suite/'.length);
        if (NOT_IN_POLICY.has(to) || IMPORTABLE_ANYWHERE.has(to)) continue;

        expect(
          allowed?.includes(to),
          `${scopedName} declares ${depName}, which spec 01-architecture.md §3.1 forbids for "${ownName}" ` +
            `(allowed: ${allowed?.join(', ') || 'none'})`,
        ).toBe(true);
      }
    });
  }
});
