import { describe, expect, it } from 'vitest';

import { formatDateTime } from '../dates';

// One date format for History, the timeline and Settings → Network, in the locale the app runs under.
describe('formatDateTime', () => {
  it('writes a medium date and a short time in the default locale', () => {
    const at = '2026-10-14T09:30:00.000Z';
    expect(formatDateTime(at)).toBe(
      new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
    );
  });
});
