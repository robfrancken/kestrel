import { expect, test } from '../fixtures/app';

// A spec whose requirements aren't met is skipped, with the reason, before the app starts (WP 2.9 item 4).
// `available` is a worker option, so overriding it takes a file of its own.

test.use({ requires: ['postgres', 'ssh'], available: [] });

// eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring pattern.
test.afterEach(({}, testInfo) => {
  expect(testInfo.status).toBe('skipped');
  expect(testInfo.annotations).toContainEqual(
    expect.objectContaining({
      type: 'skip',
      description: 'Needs postgres, ssh, which are not available here (see e2e/README.md).',
    }),
  );
});

test('is skipped with the reason', () => {
  throw new Error('This test should have been skipped.');
});
