import { describe, expect, it } from 'vitest';

import { monitorGroupId, parseMonitorGroupId, type ErrorSighting } from '../index';
import { SERVER_ID, useMonitorStore } from './fixture';

// Monitor applet design §4.5 and MON-12: error groups by fingerprint.

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 10, 14, 10, 0, 0);
const KEY_A = 'a'.repeat(32);
const KEY_B = 'b'.repeat(32);

const sighting = (key: string, at: number, overrides: Partial<ErrorSighting> = {}): ErrorSighting => ({
  key,
  kind: 'laravel',
  level: 4,
  title: 'QueryException: SQLSTATE[23000]',
  culprit: 'app/Http/Controllers/OrderController.php:42',
  release: '20261114100000',
  at,
  sample: { sourceId: 'laravel', message: 'SQLSTATE[23000] for order 7', detail: '#0 {main}' },
  ...overrides,
});

describe('monitor error groups', () => {
  const f = useMonitorStore();

  it('groups sightings by key, with counts, first and last seen, releases and the latest sample', () => {
    expect(f.store.recordError(sighting(KEY_A, T0))).toEqual({
      groupId: monitorGroupId(SERVER_ID, KEY_A),
      isNew: true,
      regressed: false,
      status: 'open',
    });
    f.store.recordError(
      sighting(KEY_A, T0 + HOUR, {
        level: 5,
        release: null,
        sample: { sourceId: 'laravel', message: 'SQLSTATE[23000] for order 9', detail: null },
      }),
    );
    const group = f.store.errorGroup(KEY_A, T0 + HOUR)!;
    expect(group).toMatchObject({
      serverId: SERVER_ID,
      count: 2,
      level: 5,
      firstSeen: new Date(T0).toISOString(),
      lastSeen: new Date(T0 + HOUR).toISOString(),
      firstRelease: '20261114100000',
      lastRelease: '20261114100000',
      sample: { message: 'SQLSTATE[23000] for order 9', detail: null },
    });
    expect(group.hourly).toHaveLength(24);
    expect(group.hourly.slice(-2)).toEqual([1, 1]);
    expect(parseMonitorGroupId(group.groupId)).toEqual({ key: KEY_A, serverId: SERVER_ID });
  });

  it('opens a resolved group again as regressed, and keeps counting an ignored one', () => {
    f.store.recordError(sighting(KEY_A, T0));
    expect(f.store.setErrorStatus(KEY_A, 'resolved')).toBe(true);
    expect(f.store.recordError(sighting(KEY_A, T0 + HOUR))).toMatchObject({
      regressed: true,
      status: 'open',
    });
    expect(f.store.errorGroup(KEY_A, T0 + HOUR)?.regressedAt).toBe(new Date(T0 + HOUR).toISOString());

    f.store.recordError(sighting(KEY_B, T0));
    f.store.setErrorStatus(KEY_B, 'ignored');
    expect(f.store.recordError(sighting(KEY_B, T0 + HOUR))).toMatchObject({
      regressed: false,
      status: 'ignored',
    });
    expect(f.store.errorGroup(KEY_B, T0 + HOUR)?.count).toBe(2);
    expect(f.store.setErrorStatus('c'.repeat(32), 'resolved')).toBe(false);
  });

  it('lists in pages by last seen, count or first seen, and filters by status', () => {
    f.store.recordError(sighting(KEY_A, T0));
    f.store.recordError(sighting(KEY_A, T0 + 2 * HOUR));
    f.store.recordError(sighting(KEY_B, T0 + HOUR));
    f.store.setErrorStatus(KEY_B, 'resolved');
    const ids = (sort: 'lastSeen' | 'count' | 'firstSeen') =>
      f.store
        .errorGroups({ sort, limit: 10 }, T0 + 3 * HOUR)
        .groups.map((g) => parseMonitorGroupId(g.groupId)?.key);
    expect(ids('lastSeen')).toEqual([KEY_A, KEY_B]);
    expect(ids('count')).toEqual([KEY_A, KEY_B]);
    expect(ids('firstSeen')).toEqual([KEY_B, KEY_A]);
    const first = f.store.errorGroups({ sort: 'lastSeen', limit: 1 }, T0 + 3 * HOUR);
    expect(first.more).toBe(true);
    const next = f.store.errorGroups(
      { sort: 'lastSeen', limit: 1, before: { value: T0 + 2 * HOUR, groupId: first.groups[0]!.groupId } },
      T0 + 3 * HOUR,
    );
    expect(next.groups.map((g) => g.status)).toEqual(['resolved']);
    expect(next.more).toBe(false);
    expect(f.store.errorGroups({ sort: 'count', status: 'open', limit: 10 }, T0).groups).toHaveLength(1);
  });

  it('caps the title, and names a group by its kind when the title is empty', () => {
    f.store.recordError(sighting(KEY_A, T0, { title: 'x'.repeat(400) }));
    f.store.recordError(sighting(KEY_B, T0, { title: '', kind: 'nginxError' }));
    expect(f.store.errorGroup(KEY_A, T0)?.title).toHaveLength(300);
    expect(f.store.errorGroup(KEY_B, T0)?.title).toBe('nginxError');
  });

  it('forgets groups unseen for 90 days, with their counts', () => {
    f.store.recordError(sighting(KEY_A, T0));
    f.store.recordError(sighting(KEY_B, T0 + 80 * 24 * HOUR));
    f.store.sweepErrors(T0 + 91 * 24 * HOUR);
    expect(f.store.errorGroup(KEY_A, T0)).toBeNull();
    expect(f.store.errorGroup(KEY_B, T0)).not.toBeNull();
    // A new sighting of a forgotten group starts it again.
    expect(f.store.recordError(sighting(KEY_A, T0 + 92 * 24 * HOUR)).isNew).toBe(true);
  });
});
