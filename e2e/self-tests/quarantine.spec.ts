import { expect, quarantineReason, test } from '../fixtures/app';

// Flake control (WP 2.9 item 6): `@quarantine` needs a tracking issue, and skips unless E2E_QUARANTINE=1.

const ISSUE = 'https://github.com/example/repo/issues/123';

test('the quarantine rule', () => {
  expect(quarantineReason([], [])).toBeNull();
  expect(quarantineReason(['@quarantine'], [{ type: 'issue', description: ISSUE }])).toBe(
    `Quarantined, see ${ISSUE} (run with E2E_QUARANTINE=1).`,
  );
  expect(() => quarantineReason(['@quarantine'], [])).toThrow(/needs a tracking issue/);
  expect(() => quarantineReason(['@quarantine'], [{ type: 'issue', description: 'later' }])).toThrow();
});

test.describe('a quarantined test', () => {
  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring pattern.
  test.afterEach(({}, testInfo) => {
    if (process.env['E2E_QUARANTINE'] === '1') return;
    expect(testInfo.status).toBe('skipped');
  });

  test(
    'with an issue link is skipped by default',
    { tag: '@quarantine', annotation: { type: 'issue', description: ISSUE } },
    () => {
      expect(process.env['E2E_QUARANTINE']).toBe('1');
    },
  );
});

test.fail('a quarantined test without an issue link fails', { tag: '@quarantine' }, () => {});
