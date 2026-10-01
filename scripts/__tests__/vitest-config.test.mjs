import { describe, expect, it } from 'vitest';

const configUrl = new URL('../../vitest.config.ts', import.meta.url);

/**
 * Docker-dependent tests (driver conformance, SSH integration, core integration — spec
 * 04-quality.md §1) must never run inside `pnpm test`, which CI's `unit` job runs on Linux,
 * macOS and Windows runners that have no Docker. The `packages` project's `exclude` is what
 * keeps that true; this test reads the real config so the exclusion cannot silently regress.
 */
describe('vitest.config.ts keeps Docker-dependent tests out of `pnpm test`', () => {
  it('excludes test/integration/, *.integration.test.ts and *.conformance.test.ts from the packages project', async () => {
    const config = (await import(configUrl)).default;
    const projects = config.test?.projects ?? [];
    const packagesProject = projects.find(
      (project) => typeof project === 'object' && project !== null && project.test?.name === 'packages',
    );

    expect(packagesProject, 'vitest.config.ts must declare a "packages" project').toBeDefined();

    const exclude = packagesProject?.test?.exclude ?? [];
    expect(exclude).toEqual(
      expect.arrayContaining([
        '**/test/integration/**',
        '**/*.integration.test.ts',
        '**/*.conformance.test.ts',
      ]),
    );

    // Setting `exclude` can replace Vitest's own defaults, so node_modules must stay excluded too.
    expect(exclude.some((pattern) => pattern.includes('node_modules'))).toBe(true);
  });
});
