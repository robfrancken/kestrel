import { describe, expect, it } from 'vitest';

import { formatDuration } from '../composables/display';

// Spec 03 §8 and WP 5.22: durations read "120 ms" or "3.4 s", the unit from the locale file so it is translated.

const t = (key: string, params: Record<string, unknown>): string => `${key}:${String(params['value'])}`;

describe('formatDuration', () => {
  it('says milliseconds under a second and seconds from one, through the locale file', () => {
    expect(formatDuration(120.4, t)).toBe(`query.duration.ms:${(120).toLocaleString()}`);
    expect(formatDuration(3400, t)).toBe(
      `query.duration.seconds:${(3.4).toLocaleString(undefined, { minimumFractionDigits: 1 })}`,
    );
  });
});
