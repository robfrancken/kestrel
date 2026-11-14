import { DEPLOY_LOG_LINE_MAX_BYTES, type DeployLogLine } from '@suite/contracts';

import { redactSecretShapes } from '#core/util/redact';
import { cutUtf8 } from '#core/util/utf8';

// One log line as a window gets it (deploy Phase 4 plan §3.2, review focus 2 and 3). The Server has already masked the
// `.env`'s values and cut the line at LOG_CUT_BYTES. Here the raw line is cut at DEPLOY_LOG_LINE_MAX_BYTES on a whole
// character first, ending in …, so what shows starts within the bytes the Server's mask saw whole (#405's review, item
// 4). Then ANSI escapes go whole, every other control character but tab goes, and so do the bidi and invisible
// formatting characters that could make a line read as another (item 5). Anything shaped like a secret is redacted
// (the Server's mask knows only the `.env`'s values), and the line is cut again if that made it longer. Its time, when
// it starts the way one of the sources writes it, places it among the deploy markers (deploy.releases.list's history);
// a time without a zone is UTC, as on a Server left at its default.

/**
 * Where the Server cuts a line, before its mask: twice a window's line, so a secret of up to 4 KiB that starts in what
 * the window shows is masked whole.
 */
export const LOG_CUT_BYTES = 2 * DEPLOY_LOG_LINE_MAX_BYTES + 1;

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-?]{0,32}[ -/]{0,8}[@-~]|\u009b[0-?]{0,32}[ -/]{0,8}[@-~]|\u001b[@-_]/g;
const CONTROL =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const ELLIPSIS = '…';
const ELLIPSIS_BYTES = Buffer.byteLength(ELLIPSIS);

export function cleanLine(raw: string): DeployLogLine {
  const long = Buffer.byteLength(raw) > DEPLOY_LOG_LINE_MAX_BYTES;
  const kept = long ? cutUtf8(raw, DEPLOY_LOG_LINE_MAX_BYTES - ELLIPSIS_BYTES) : raw;
  let text = redactSecretShapes(kept.replace(ANSI, '').replace(CONTROL, ''));
  const grown = Buffer.byteLength(text) > DEPLOY_LOG_LINE_MAX_BYTES - (long ? ELLIPSIS_BYTES : 0);
  if (grown) text = cutUtf8(text, DEPLOY_LOG_LINE_MAX_BYTES - ELLIPSIS_BYTES);
  const cut = long || grown;
  if (cut) text += ELLIPSIS;
  return { text, cut, at: lineTime(text) };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Laravel's and the workers' `[2026-10-28 09:15:02]` (or ISO 8601 with a zone), and nginx's error log `2026/10/28`. */
const NUMERIC =
  /^\s{0,8}\[?(\d{4})[-/](\d{2})[-/](\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:[.,](\d{1,9}))?(Z|[+-]\d{2}:?\d{2})?/;
/** PHP-FPM's `[28-Oct-2026 09:15:02]`. */
const FPM = /^\s{0,8}\[(\d{2})-([A-Z][a-z]{2})-(\d{4}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?\]/;
/** nginx's access log `[28/Oct/2026:09:15:02 +0100]`, after the client's address and user. */
const ACCESS = /\[(\d{2})\/([A-Z][a-z]{2})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-]\d{4})\]/;
const ACCESS_WITHIN = 256;

/** Minutes east of UTC: `Z`, `+0100`, `-05:30`. */
function offsetOf(zone: string | undefined): number {
  if (zone === undefined || zone === 'Z') return 0;
  const [, sign = '+', hours = '0', minutes = '0'] = /^([+-])(\d{2}):?(\d{2})$/.exec(zone) ?? [];
  return (sign === '-' ? -1 : 1) * (Number(hours) * 60 + Number(minutes));
}

function isoOf(
  [year, month, day, hours, minutes, seconds]: number[],
  fraction: string | undefined,
  zone: string | undefined,
): string | null {
  const local = Date.UTC(
    year!,
    month! - 1,
    day,
    hours,
    minutes,
    seconds,
    Number((fraction ?? '0').padEnd(3, '0').slice(0, 3)),
  );
  const date = new Date(local);
  // Out of range (a 13th month, a 30 February, 25 o'clock) rolls over: no time.
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month! - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hours ||
    date.getUTCMinutes() !== minutes ||
    date.getUTCSeconds() !== seconds
  )
    return null;
  return new Date(local - offsetOf(zone) * 60_000).toISOString();
}

/** A named month's date and time fields as numbers, or null for a month that isn't one. */
function named(match: RegExpExecArray): number[] | null {
  const month = MONTHS.indexOf(match[2] ?? '') + 1;
  return month === 0 ? null : [match[3], month, match[1], match[4], match[5], match[6]].map(Number);
}

/** The time a line starts with, as ISO 8601 in UTC, or null. */
export function lineTime(text: string): string | null {
  const numeric = NUMERIC.exec(text);
  if (numeric) return isoOf(numeric.slice(1, 7).map(Number), numeric[7], numeric[8]);
  const fpm = FPM.exec(text);
  if (fpm) {
    const fields = named(fpm);
    return fields && isoOf(fields, fpm[7], undefined);
  }
  const access = ACCESS.exec(text.slice(0, ACCESS_WITHIN));
  const fields = access && named(access);
  return access && fields ? isoOf(fields, undefined, access[7]) : null;
}
