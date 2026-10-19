import { readdirSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const configUrl = new URL('../../vitest.config.ts', import.meta.url);
const projects = (await import(configUrl)).default.test?.projects ?? [];

/**
 * Docker-dependent tests (driver conformance, SSH integration, core integration — spec
 * 04-quality.md §1) must never run inside `pnpm test`, which CI's `unit` job runs on Linux,
 * macOS and Windows runners that have no Docker. The `exclude` of each packages/* project
 * without a config of its own is what keeps that true; this test reads the real config so the
 * exclusion cannot silently regress.
 */
describe('vitest.config.ts keeps Docker-dependent tests out of `pnpm test`', () => {
  const inline = projects.filter(
    (project) =>
      typeof project === 'object' && project !== null && project.test?.root?.startsWith('packages/'),
  );

  it('gives every folder in packages/ a project', () => {
    const roots = projects.map((project) => (typeof project === 'string' ? project : project.test?.root));
    const folders = readdirSync(new URL('../../packages', import.meta.url), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `packages/${entry.name}`);
    expect(folders.filter((folder) => !roots.includes(folder))).toEqual([]);
    expect(inline.length).toBeGreaterThan(0);
  });

  it.each(inline.map((project) => [project.test.root, project.test.exclude ?? []]))(
    '%s excludes test/integration/, *.integration.test.ts and *.conformance.test.ts',
    (_root, exclude) => {
      expect(exclude).toEqual(
        expect.arrayContaining([
          '**/test/integration/**',
          '**/*.integration.test.ts',
          '**/*.conformance.test.ts',
        ]),
      );

      // Setting `exclude` can replace Vitest's own defaults, so node_modules must stay excluded too.
      expect(exclude.some((pattern) => pattern.includes('node_modules'))).toBe(true);
    },
  );
});
