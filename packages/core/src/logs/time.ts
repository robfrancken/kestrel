import type { ParseContext } from './types';

// Monitor applet design §4.5, Times: a time without an offset is in the server's (from the cycle's `date`), a line that
// carries one keeps it, a syslog line without a year takes the read's year (December read in January is last year),
// and a line with no readable time gets the read time, marked approximate. Every time comes out as ISO 8601 in UTC.

export interface EntryTime {
  at: string;
  approx: boolean;
}

const MONTHS: Readonly<Record<string, number>> = {
  Jan: 1,
  Feb: 2,
  Mar: 3,
  Apr: 4,
  May: 5,
  Jun: 6,
  Jul: 7,
  Aug: 8,
  Sep: 9,
  Oct: 10,
  Nov: 11,
  Dec: 12,
};

/** A month's number from its English abbreviation (`Nov`), or 0. */
export const monthNumber = (name: string): number => MONTHS[name] ?? 0;

/** The read time, for a line with none of its own. */
export function readTime(ctx: ParseContext): EntryTime {
  const ms = Date.parse(ctx.readAt);
  return { at: Number.isNaN(ms) ? new Date(0).toISOString() : new Date(ms).toISOString(), approx: true };
}

/** Minutes east of UTC: `Z`, `UTC`, `GMT`, `+01`, `+0100`, `-05:30`; null for a zone name only its tz database knows. */
export function zoneMinutes(zone: string): number | null {
  if (/^(?:Z|UTC|GMT)$/i.test(zone)) return 0;
  const found = /^([+-])(\d{2})(?::?(\d{2}))?$/.exec(zone);
  if (!found) return null;
  const minutes = Number(found[2]) * 60 + Number(found[3] ?? 0);
  return minutes > 18 * 60 ? null : (found[1] === '-' ? -1 : 1) * minutes;
}

export interface WallClock {
  year: number;
  month: number;
  day: number;
  hours: number;
  minutes: number;
  seconds: number;
  /** The digits after the seconds' separator, if any. */
  fraction?: string;
}

/**
 * A wall-clock time in a zone `offsetMinutes` east of UTC, as UTC; null when the parts aren't a real time (a 13th month,
 * a 31st of November), so the caller falls back to the read time.
 */
export function utcOf(clock: WallClock, offsetMinutes: number): string | null {
  const { year, month, day, hours, minutes, seconds } = clock;
  if (month < 1 || month > 12 || day < 1 || hours > 23 || minutes > 59 || seconds > 60) return null;
  const ms = Number(((clock.fraction ?? '') + '000').slice(0, 3));
  const local = Date.UTC(year, month - 1, day, hours, minutes, Math.min(seconds, 59), ms);
  if (new Date(local).getUTCDate() !== day) return null;
  return new Date(local - offsetMinutes * 60_000).toISOString();
}

/** `utcOf`, or the read time marked approximate. */
export function timeOf(clock: WallClock | null, offsetMinutes: number, ctx: ParseContext): EntryTime {
  const at = clock === null ? null : utcOf(clock, offsetMinutes);
  return at === null ? readTime(ctx) : { at, approx: false };
}

/**
 * `YYYY-MM-DD` and a time, with `-`, `/` or `T` between the parts as the format has it, an optional fraction after `.`
 * or `,`, and an optional zone. Anchored, and every part bounded.
 */
const NUMERIC =
  /^(\d{4})[-/](\d{2})[-/](\d{2})[ T]{1,2}(\d{1,2}):(\d{2}):(\d{2})(?:[.,](\d{1,9}))?(Z|[+-]\d{2}(?::?\d{2})?)?/;

/**
 * A numeric time at the start of `text`, in its own zone when it has one, else in `fallbackOffset` minutes east of UTC;
 * null when `text` doesn't start with one.
 */
export function numericTime(text: string, fallbackOffset: number, ctx: ParseContext): EntryTime | null {
  const found = NUMERIC.exec(text);
  if (!found) return null;
  const [, year, month, day, hours, minutes, seconds, fraction, zone] = found;
  const offset = zone === undefined ? fallbackOffset : (zoneMinutes(zone) ?? fallbackOffset);
  return timeOf(
    {
      year: Number(year),
      month: Number(month),
      day: Number(day),
      hours: Number(hours),
      minutes: Number(minutes),
      seconds: Number(seconds),
      fraction,
    },
    offset,
    ctx,
  );
}

/**
 * A syslog time without a year (`Nov 14 10:00:00`) in the server's offset: the read's year, or the year before when
 * that would put the line more than a day after the read (a December line read in January).
 */
export function syslogTime(month: string, day: string, clock: string, ctx: ParseContext): EntryTime {
  const [hours, minutes, seconds] = clock.split(':').map(Number);
  const read = Date.parse(ctx.readAt);
  if (Number.isNaN(read)) return readTime(ctx);
  const readYear = new Date(read + ctx.offsetMinutes * 60_000).getUTCFullYear();
  const at = (year: number) =>
    utcOf(
      {
        year,
        month: monthNumber(month),
        day: Number(day),
        hours: hours!,
        minutes: minutes!,
        seconds: seconds!,
      },
      ctx.offsetMinutes,
    );
  const thisYear = at(readYear);
  if (thisYear === null) return readTime(ctx);
  const ahead = Date.parse(thisYear) - read > 24 * 60 * 60_000;
  return { at: ahead ? (at(readYear - 1) ?? thisYear) : thisYear, approx: false };
}
