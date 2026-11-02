import { describe, expect, it } from 'vitest';

import { formatDuration } from '../composables/format';

// Spec 03 §8 and WP 5.22: "120 ms", "3.4 s", then minutes, hours and days, the units from the locale file.

const t = (key: string, params: Record<string, unknown>): string => `${key}${JSON.stringify(params)}`;

describe('formatDuration', () => {
  it('picks the unit by length and passes the numbers to the locale file', () => {
    expect(formatDuration(120.4, t)).toBe('serverActivity.duration.ms{"value":120}');
    expect(formatDuration(3400, t)).toBe('serverActivity.duration.seconds{"value":"3.4"}');
    expect(formatDuration(125_000, t)).toBe('serverActivity.duration.minutes{"minutes":2,"seconds":5}');
    expect(formatDuration(3_725_000, t)).toBe('serverActivity.duration.hours{"hours":1,"minutes":2}');
    expect(formatDuration(90_000_000, t)).toBe('serverActivity.duration.days{"days":1,"hours":1}');
  });
});
