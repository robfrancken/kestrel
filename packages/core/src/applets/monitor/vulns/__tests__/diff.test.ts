import { describe, expect, it } from 'vitest';

import { diffFindings, FIXED_KEPT_MS, type StoredFinding } from '../diff';
import type { FoundVuln } from '../findings';

// Monitor applet design §4.6 step 10: each scan against the last. Still there keeps its first sighting, new is new
// (a fixed one coming back too), gone is fixed on the scan's date and kept 90 days.

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-14T10:00:00Z');
const found = (findingId: string) => ({ findingId }) as FoundVuln;
const stored = (findingId: string, patch: Partial<StoredFinding> = {}): StoredFinding => ({
  found: found(findingId),
  status: 'open',
  firstSeenAt: NOW - 10 * DAY,
  fixedAt: null,
  ...patch,
});

describe('diffFindings', () => {
  it('keeps a finding still there, adds a new one, and marks one gone fixed', () => {
    const diff = diffFindings([stored('a'), stored('b')], [found('a'), found('c')], NOW);
    expect(diff.added.map((f) => f.findingId)).toEqual(['c']);
    expect(diff.fixedFindings).toBe(1);
    expect(diff.findings).toEqual([
      stored('a'),
      { found: found('c'), status: 'open', firstSeenAt: NOW, fixedAt: null },
      stored('b', { status: 'fixed', fixedAt: NOW }),
    ]);
  });

  it('counts a fixed finding that comes back as new, keeping its first sighting', () => {
    const diff = diffFindings([stored('a', { status: 'fixed', fixedAt: NOW - DAY })], [found('a')], NOW);
    expect(diff.added).toHaveLength(1);
    expect(diff.findings).toEqual([stored('a')]);
  });

  it('keeps fixed findings 90 days, then drops them', () => {
    const recent = stored('a', { status: 'fixed', fixedAt: NOW - FIXED_KEPT_MS + DAY });
    const old = stored('b', { status: 'fixed', fixedAt: NOW - FIXED_KEPT_MS - DAY });
    const diff = diffFindings([recent, old], [], NOW);
    expect(diff.findings).toEqual([recent]);
    expect(diff.fixedFindings).toBe(0);
  });

  it('takes a finding found twice in one scan once', () => {
    expect(diffFindings([], [found('a'), found('a')], NOW).findings).toHaveLength(1);
  });
});
