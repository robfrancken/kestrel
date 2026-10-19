import { describe, expect, it } from 'vitest';

import unitConfig from '../../vitest.config.ts';
import integrationConfig, { INTEGRATION_INCLUDE } from '../../vitest.integration.config.ts';

// `pnpm test` and `pnpm test:integration` split the tests between them (spec 04 §1): a file that needs Docker is in
// the integration run and excluded from its package's unit project.

/** The unit project for a file in packages/<name>/. */
const unitProject = (file) =>
  unitConfig.test.projects.find((p) => typeof p === 'object' && p.test?.name === file.split('/')[1]);

/** Minimal glob matcher for the patterns these configs use (`**`, `*`). */
function matches(pattern, file) {
  const regex = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '@@GLOBSTAR@@')
    .replace(/\*\*/g, '.*')
    .replace(/\*/g, '[^/]*')
    .replace(/@@GLOBSTAR@@/g, '(?:.*/)?');
  return new RegExp(`^${regex}$`).test(file);
}

describe('test:integration', () => {
  it.each([
    'packages/driver-postgres/test/postgres.conformance.test.ts',
    'packages/ssh/test/tunnel.integration.test.ts',
    'packages/core/test/integration/query.test.ts',
  ])('selects %s, which the unit run excludes', (file) => {
    expect(INTEGRATION_INCLUDE.some((pattern) => matches(pattern, file))).toBe(true);
    const relative = file.split('/').slice(2).join('/');
    expect(unitProject(file).test.exclude.some((pattern) => matches(pattern, relative))).toBe(true);
  });

  it('leaves ordinary unit tests to pnpm test', () => {
    expect(INTEGRATION_INCLUDE.some((pattern) => matches(pattern, 'packages/core/test/start.test.ts'))).toBe(
      false,
    );
  });

  it('passes with no tests and allows slow cases', () => {
    expect(integrationConfig.test).toMatchObject({ passWithNoTests: true, testTimeout: 60_000 });
  });
});
