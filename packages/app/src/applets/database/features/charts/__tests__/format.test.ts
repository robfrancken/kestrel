import { describe, expect, it } from 'vitest';

import { clipLabel, percentText, tickText, timeText, valueText } from '../plot/format';

// WP 5.15 plan §2.5: the chart's own text. Numbers are the chart's (sums, averages, ticks), so they follow the locale;
// times are written in UTC, as their wall-clock text was read.

describe('chart text', () => {
  it('writes number ticks compactly past 10,000, with the decimals their step needs', () => {
    expect(tickText(1_200_000, null, 'en', 200_000)).toBe('1.2M');
    expect(tickText(0.25, null, 'en', 0.05)).toBe('0.25');
    expect(tickText(2_000, null, 'en', 500)).toBe('2,000');
  });

  it('writes time ticks by their unit, in UTC whatever the zone', () => {
    const at = Date.UTC(2026, 2, 5, 13, 45);
    expect(tickText(Date.UTC(2026, 0, 1), 'year', 'en', 0)).toBe('2026');
    expect(tickText(at, 'day', 'en', 0)).toBe('Mar 5');
    expect(tickText(at, 'minute', 'en', 0)).toBe('13:45');
    expect(tickText(Date.UTC(2026, 2, 1), 'month', 'en', 0)).toBe('Mar 2026');
  });

  it('writes values with the locale’s grouping, and nothing for a missing one', () => {
    expect(valueText(1240.5, 'de')).toBe('1.240,5');
    expect(valueText(1240.5, 'en')).toBe('1,240.5');
    expect(valueText(null, 'en')).toBe('');
  });

  it('writes a pie share as a whole percentage, in the locale’s way', () => {
    expect(percentText(0.4237, 'en')).toBe('42%');
    expect(percentText(0.4237, 'de').replace(/\s/g, ' ')).toBe('42 %');
  });

  it('writes a time as the grid does, in UTC', () => {
    expect(timeText(Date.UTC(2026, 2, 5), false)).toBe('2026-03-05');
    expect(timeText(Date.UTC(2026, 2, 5, 13, 45, 10), true)).toBe('2026-03-05 13:45:10');
  });

  it('clips a long label with an ellipsis, by characters, and shows control characters as escapes', () => {
    expect(clipLabel('short', 24)).toBe('short');
    expect(clipLabel('x'.repeat(30), 24)).toBe(`${'x'.repeat(23)}…`);
    expect(clipLabel('😀'.repeat(30), 24)).toBe(`${'😀'.repeat(23)}…`);
    expect(clipLabel('a\u202Eb', 24)).toBe('a\\u{202E}b');
  });
});
