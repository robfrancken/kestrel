import { onScopeDispose, shallowRef, type ShallowRef } from 'vue';

// How long ago something happened, as Home's sections say it (home design, approved canvas): compact in a column
// ("12m", "3h", "Yesterday", "3d", "2w"), spelled out on a card ("12 minutes ago", "3 days ago"), and the date once it
// is more than a few weeks old. Features' sections import it from here, as they do HomeCard.

const MINUTE = 60;
const HOUR = 3600;
const DAY = 86_400;
const WEEK = 7 * DAY;
const DATED = 5 * WEEK;

export type AgeStyle = 'short' | 'long';

/**
 * The two phrases Intl has no fixed wording for, from the caller's locale: "Just now" and "Yesterday" on their own,
 * `shell.home.age.inSentence` ("just now", "yesterday") when the age is part of a sentence ("Opened just now").
 */
export interface AgeWords {
  now: string;
  yesterday: string;
}

function count(value: number, unit: 'minute' | 'hour' | 'day' | 'week', style: AgeStyle): string {
  return style === 'short'
    ? new Intl.NumberFormat(undefined, { style: 'unit', unit, unitDisplay: 'narrow' }).format(value)
    : new Intl.RelativeTimeFormat(undefined, { numeric: 'always' }).format(-value, unit);
}

/** `iso` as Home says it at `now`; a time a little ahead of the clock is "just now". */
export function homeAge(iso: string, now: Date, style: AgeStyle, words: AgeWords): string {
  const at = new Date(iso);
  const seconds = Math.floor((now.getTime() - at.getTime()) / 1000);
  if (seconds < MINUTE) return words.now;
  if (seconds < HOUR) return count(Math.floor(seconds / MINUTE), 'minute', style);
  if (seconds < DAY) return count(Math.floor(seconds / HOUR), 'hour', style);
  if (seconds < 2 * DAY) return words.yesterday;
  if (seconds < WEEK) return count(Math.floor(seconds / DAY), 'day', style);
  if (seconds < DATED) return count(Math.floor(seconds / WEEK), 'week', style);
  return at.toLocaleDateString(undefined, {
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
    month: 'short',
    day: 'numeric',
  });
}

/** The time now, moving on every minute while the calling component lives, so "12m" becomes "13m". */
export function useNow(): Readonly<ShallowRef<Date>> {
  const now = shallowRef(new Date());
  const timer = setInterval(() => {
    now.value = new Date();
  }, MINUTE * 1000);
  onScopeDispose(() => clearInterval(timer));
  return now;
}
