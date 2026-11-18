import { describe, expect, it } from 'vitest';

import { formatBinaryBytes, formatDuration, formatShortCount } from '../composables/display';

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

// WP 5.5 PR 6: the server's read progress, "Read 12.3 M of ~100 M rows · 96 MiB".
describe('formatShortCount and formatBinaryBytes', () => {
  it('shortens large counts to K, M or B, and leaves small ones whole', () => {
    expect(formatShortCount(950, t)).toBe((950).toLocaleString());
    expect(formatShortCount(12_345, t)).toBe(`query.units.thousand:${(12.3).toLocaleString()}`);
    expect(formatShortCount(12_345_678, t)).toBe(`query.units.million:${(12.3).toLocaleString()}`);
    expect(formatShortCount(2_000_000_000, t)).toBe('query.units.billion:2');
  });

  it('writes bytes in binary units', () => {
    expect(formatBinaryBytes(512, t)).toBe('query.units.bytes:512');
    expect(formatBinaryBytes(1536, t)).toBe(`query.units.kib:${(1.5).toLocaleString()}`);
    expect(formatBinaryBytes(96 * 1024 * 1024, t)).toBe('query.units.mib:96');
  });
});
