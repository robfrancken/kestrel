import type { LoggedException, StackFrame } from '../types';

// PHP's own error text (monitor design §4.5), shared by the Laravel, PHP-FPM and nginx error parsers: a fatal error
// ("PHP Fatal error:  Uncaught RuntimeException: boom in /app/x.php:17", or "… in /app/x.php on line 12") and the
// frames of a stack trace ("#0 /app/x.php(54): App\Foo->bar()"). Laravel's text sits inside a JSON string, so its
// backslashes come doubled.

const FATAL = 'PHP Fatal error:';
/** How much of a fatal error is read: the class, message and place come first. */
const FATAL_SCAN = 4096;
const UNCAUGHT = /^Uncaught ([A-Za-z_\\][\w\\]{0,255})(?::\s|\s)/;
/** The first ` in /path:17` or ` in /path on line 12`; the path has no space or quote. */
const PLACE = / in (\/[^\s"]{1,1024}?)(?::(\d{1,9})\b| on line (\d{1,9})\b)/;

/** JSON's escaped backslashes, quotes and slashes, as Laravel writes text inside its context string. */
export const unescapeJson = (text: string): string => text.replace(/\\(["\\/])/g, '$1');

/** A PHP fatal error anywhere in `text` (FastCGI's stderr, a pool's child), or null. */
export function phpFatal(text: string): LoggedException | null {
  const at = text.indexOf(FATAL);
  if (at < 0) return null;
  const rest = text.slice(at + FATAL.length, at + FATAL.length + FATAL_SCAN).trimStart();
  const uncaught = UNCAUGHT.exec(rest);
  const body = uncaught ? rest.slice(uncaught[0].length) : rest;
  const place = PLACE.exec(body);
  const message = (place ? body.slice(0, place.index) : body.replace(/"\s.*$/, '')).trim();
  return {
    class: uncaught ? unescapeJson(uncaught[1]!) : 'PHP Fatal error',
    message,
    file: place?.[1] ?? null,
    line: place ? Number(place[2] ?? place[3]) : null,
    frames: [],
  };
}

const FRAME = /^#\d{1,4} ([^()\s][^()]{0,2047})\((\d{1,9})\): ([^(\s]{1,512})/;
const INTERNAL = /^#\d{1,4} \[internal function\]: ([^(\s]{1,512})/;

/** A stack trace line as a frame, or null for `#9 {main}` and anything that isn't one. */
export function stackFrame(line: string): StackFrame | null {
  const found = FRAME.exec(line);
  if (found) return { file: found[1]!, line: Number(found[2]), call: unescapeJson(found[3]!) };
  const internal = INTERNAL.exec(line);
  return internal ? { file: null, line: null, call: unescapeJson(internal[1]!) } : null;
}

/** `/app/x.php:31`, as Monolog writes a file and line, into its parts. */
export function fileAndLine(text: string): { file: string; line: number | null } {
  const colon = text.lastIndexOf(':');
  const line = text.slice(colon + 1);
  return colon > 0 && /^\d{1,9}$/.test(line)
    ? { file: text.slice(0, colon), line: Number(line) }
    : { file: text, line: null };
}
