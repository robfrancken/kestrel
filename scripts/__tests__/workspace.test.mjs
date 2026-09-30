import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));

/** Spec 01-architecture.md §3. */
const PACKAGES = [
  'contracts',
  'rpc',
  'driver-api',
  'driver-postgres',
  'driver-mysql',
  'driver-sqlite',
  'ssh',
  'sql-tools',
  'core',
  'mock-core',
  'ui-kit',
  'grid',
  'sql-editor',
  'app',
];

describe('workspace packages (spec 01 §3)', () => {
  it.each(PACKAGES)('packages/%s is a private ESM package exporting its TypeScript source', (name) => {
    const dir = path.join(root, 'packages', name);
    const manifestPath = path.join(dir, 'package.json');
    expect(existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    expect(manifest).toMatchObject({
      name: `@freetable/${name}`,
      private: true,
      type: 'module',
      exports: { '.': './src/index.ts' },
    });
    expect(manifest.scripts?.typecheck).toMatch(/--noEmit -p tsconfig\.json$/);
    expect(existsSync(path.join(dir, 'tsconfig.json'))).toBe(true);
    expect(existsSync(path.join(dir, 'src', 'index.ts'))).toBe(true);
  });
});
