import type { MonitorLogLevel } from '@suite/contracts';

import { levelFromWords } from '../levels';
import { numericTime, readTime, type EntryTime } from '../time';
import type { ParseContext, ParsedEntry } from '../types';

// What every parser shares (monitor design §4.5): a parser reads one line at a time, and either starts an entry or, for
// a multi-line kind, adds to the one before. A line no format matches is still kept, as a generic line. Every pattern
// is anchored and bounded, so a hostile 64 KiB line costs time in proportion to its length.

/** A line's reading: the entry it starts, or the text it adds to the entry before (multi-line kinds only). */
export type LineRead = ParsedEntry | { more: string };

export interface LineParser {
  /** Whether a line can continue the entry before, so the last entry of a chunk stays open in the carry. */
  multiline: boolean;
  line: (line: string, ctx: ParseContext) => LineRead;
  /** Called once an entry is complete: a multi-line kind reads what its continuation lines hold. */
  finish?: (entry: ParsedEntry) => ParsedEntry;
}

export const isMore = (read: LineRead): read is { more: string } => 'more' in read;

export function entry(
  time: EntryTime,
  level: MonitorLogLevel,
  message: string,
  extra: Partial<ParsedEntry> = {},
): ParsedEntry {
  return { at: time.at, approx: time.approx, level, message, detail: null, unit: null, ...extra };
}

/** Any line: its level from its words, and a leading numeric time in the server's offset when it starts with one. */
export function genericEntry(line: string, ctx: ParseContext): ParsedEntry {
  return entry(numericTime(line, ctx.offsetMinutes, ctx) ?? readTime(ctx), levelFromWords(line), line);
}

export const generic: LineParser = { multiline: false, line: genericEntry };

/** A single-line kind: each line is an entry, read by `read`, or a generic one when it doesn't match. */
export function singleLine(read: (line: string, ctx: ParseContext) => ParsedEntry | null): LineParser {
  return { multiline: false, line: (line, ctx) => read(line, ctx) ?? genericEntry(line, ctx) };
}

/** `-` is nginx's and Apache's "none". */
export const orNone = (value: string): string | null => (value === '-' || value === '' ? null : value);
