import { z } from 'zod';

import { utf8Text } from '#contracts/text';

// Local sites design §5.2: one log file per process, stdout and stderr interleaved as written. Offsets are byte
// positions in the process's log stream: the rotated `<process>.log.1` followed by `<process>.log`. A rotation or a
// clear renumbers them.

export const SITE_LOG_PAGE_LINES = 2000;
export const SITE_LOG_PAGE_BYTES = 1024 * 1024;
export const SITE_LOG_EVENT_BYTES = 64 * 1024;
export const SITE_LOG_EVENT_LINES = 1000;
/** Lines longer than this are cut, in pages and in events. */
export const SITE_LOG_LINE_BYTES = 8 * 1024;

// beyond spec §4.2: a line carries its byte offset (a stable key for the virtualised view and the `before` of the
// next page) rather than a time: the child writes the file itself, so the core can't know when each line was written.
export interface SiteLogLine {
  offset: number;
  text: string; // ANSI colour codes stripped (Phase 1); never HTML
}

export interface SiteLogPage {
  lines: SiteLogLine[];
  start: number; // offset of the first line; 0 when the page reaches the start of what is kept
  end: number; // offset just after the last line
  rotated: boolean; // older output was rotated away, so what is kept doesn't start at the process's first line
}

const offset = z.number().int().nonnegative();
const encoder = new TextEncoder();

export const SiteLogLineSchema = z.object({ offset, text: utf8Text(SITE_LOG_LINE_BYTES, 'A log line') });

/** At most `maxLines` lines whose text is at most `maxBytes` in UTF-8 altogether. */
export const siteLogLines = (maxLines: number, maxBytes: number) =>
  z
    .array(SiteLogLineSchema)
    .max(maxLines)
    .refine((lines) => lines.reduce((sum, line) => sum + encoder.encode(line.text).length, 0) <= maxBytes, {
      message: `Log lines may be at most ${maxBytes} bytes together`,
    });

export const SiteLogPageSchema = z.object({
  lines: siteLogLines(SITE_LOG_PAGE_LINES, SITE_LOG_PAGE_BYTES),
  start: offset,
  end: offset,
  rotated: z.boolean(),
});

export const SiteLogOffsetSchema = offset;
