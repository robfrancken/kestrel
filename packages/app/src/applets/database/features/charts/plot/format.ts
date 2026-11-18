import { visibleControls } from '#app/shared/controls';
import type { TimeUnit } from './scale';

// The chart's own text (WP 5.15 plan §2.5). Ticks, sums and averages are the chart's numbers, so they follow the
// locale; times are written in UTC, as their wall-clock text was read. Labels from the database show control
// characters as escapes.

const numberFormats = new Map<string, Intl.NumberFormat>();
const timeFormats = new Map<string, Intl.DateTimeFormat>();

function numberFormat(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}\u0000${JSON.stringify(options)}`;
  let format = numberFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, options);
    numberFormats.set(key, format);
  }
  return format;
}

const TIME_OPTIONS: Record<TimeUnit, Intl.DateTimeFormatOptions> = {
  year: { year: 'numeric' },
  month: { month: 'short', year: 'numeric' },
  day: { month: 'short', day: 'numeric' },
  hour: { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  minute: { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  second: { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' },
};

function timeFormat(locale: string, unit: TimeUnit): Intl.DateTimeFormat {
  const key = `${locale}\u0000${unit}`;
  let format = timeFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, { ...TIME_OPTIONS[unit], timeZone: 'UTC' });
    timeFormats.set(key, format);
  }
  return format;
}

/** A tick's text: a time by its unit, or a number, compact past 10,000, with the decimals `step` needs. */
export function tickText(value: number, unit: TimeUnit | null, locale: string, step: number): string {
  if (unit !== null) return timeFormat(locale, unit).format(value);
  if (Math.abs(value) >= 10_000)
    return numberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
  const decimals = step > 0 && step < 1 ? Math.min(20, Math.ceil(-Math.log10(step))) : 0;
  return numberFormat(locale, { maximumFractionDigits: decimals }).format(value);
}

/** A value as the tooltip and the data table write it; '' for a missing one. */
export function valueText(value: number | null, locale: string): string {
  return value === null ? '' : numberFormat(locale, { maximumFractionDigits: 6 }).format(value);
}

/** A share (0–1) as a whole percentage in the locale's way: `42%`. */
export function percentText(share: number, locale: string): string {
  return numberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(share);
}

/** A time as the grid writes it: `2026-03-05`, or `2026-03-05 13:45:10`, in UTC. */
export function timeText(ms: number, withTime: boolean): string {
  const iso = new Date(ms).toISOString();
  return withTime ? `${iso.slice(0, 10)} ${iso.slice(11, 19)}` : iso.slice(0, 10);
}

/** A label to show: control characters as escapes, at most `max` characters (the last an ellipsis). */
export function clipLabel(text: string, max: number): string {
  const chars = [...visibleControls(text)];
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}…`;
}
