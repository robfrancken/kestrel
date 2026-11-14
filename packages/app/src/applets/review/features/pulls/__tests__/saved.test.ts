import { describe, expect, it } from 'vitest';

import { NOTHING_SAVED, parseSaved } from '../composables/saved';

// The window's saved `applets.review.data` comes from disk: only well-formed values come back.

const SHOP = { host: 'github.com', owner: 'acme', name: 'shop' };

describe('the saved review state', () => {
  it('keeps what is well formed', () => {
    const saved = { repository: SHOP, recent: [SHOP], filter: 'mine', browser: 'Safari', selected: 128 };
    expect(parseSaved(saved)).toEqual(saved);
  });

  it('drops what is not', () => {
    expect(parseSaved(null)).toEqual(NOTHING_SAVED);
    expect(
      parseSaved({
        repository: { host: '169.254.169.254', owner: 'acme', name: 'shop' },
        recent: [SHOP, { owner: 'acme' }, 'acme/blog'],
        filter: 'everything',
        browser: 'x'.repeat(81),
        selected: -1,
      }),
    ).toEqual({ ...NOTHING_SAVED, recent: [SHOP] });
  });
});
