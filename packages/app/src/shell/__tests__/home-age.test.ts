import { describe, expect, it } from 'vitest';

import { homeAge } from '../components/home/age';

// Home's times (home design, approved canvas): compact in columns ("12m", "Yesterday", "3d"), spelled out on a card
// ("12 minutes ago", "3 days ago"), and a date once it is more than a few weeks old.

const now = new Date('2026-10-17T12:00:00Z');
const ago = (seconds: number): string => new Date(now.getTime() - seconds * 1000).toISOString();
const words = { now: 'Just now', yesterday: 'Yesterday' };
const MIN = 60;
const HOUR = 3600;
const DAY = 86_400;

describe('homeAge', () => {
  it('says just now under a minute', () => {
    expect(homeAge(ago(20), now, 'short', words)).toBe('Just now');
    expect(homeAge(ago(20), now, 'long', words)).toBe('Just now');
  });

  it('counts minutes, hours and days, short and long', () => {
    expect(homeAge(ago(12 * MIN), now, 'short', words)).toBe('12m');
    expect(homeAge(ago(12 * MIN), now, 'long', words)).toBe('12 minutes ago');
    expect(homeAge(ago(3 * HOUR), now, 'short', words)).toBe('3h');
    expect(homeAge(ago(3 * HOUR), now, 'long', words)).toBe('3 hours ago');
    expect(homeAge(ago(3 * DAY), now, 'short', words)).toBe('3d');
    expect(homeAge(ago(3 * DAY), now, 'long', words)).toBe('3 days ago');
    expect(homeAge(ago(15 * DAY), now, 'short', words)).toBe('2w');
    expect(homeAge(ago(15 * DAY), now, 'long', words)).toBe('2 weeks ago');
  });

  it('says yesterday for a day ago', () => {
    expect(homeAge(ago(DAY + 2 * HOUR), now, 'short', words)).toBe('Yesterday');
    expect(homeAge(ago(DAY + 2 * HOUR), now, 'long', words)).toBe('Yesterday');
  });

  it('gives the date once it is over five weeks old', () => {
    const old = '2026-08-03T09:00:00Z';
    const date = new Date(old).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    expect(homeAge(old, now, 'short', words)).toBe(date);
    expect(homeAge(old, now, 'long', words)).toBe(date);
  });

  it('adds the year to a date from another year', () => {
    const old = '2025-12-24T09:00:00Z';
    expect(homeAge(old, now, 'short', words)).toBe(
      new Date(old).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }),
    );
  });

  it('says just now for a time a little ahead of the clock', () => {
    expect(homeAge(ago(-30), now, 'short', words)).toBe('Just now');
  });
});
