// Monitor applet design §4.5, Fingerprints: a message without what changes between two occurrences of one error.
// Numbers become <n>; UUIDs, hashes and hex ids <id>; quoted strings <s>; IP addresses <ip>; e-mail addresses
// <email>; release folders /releases/<release>/; a URL keeps its path, with id-like segments as <n>. Every pattern
// starts only where a run of its characters starts, and is bounded, so the whole is linear in the text's length.

const URL = /\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s"'<>]{1,2048}/gi;
const RELEASE = /\/releases\/[^/\s]{1,64}\//g;
const EMAIL = /(?<![\w.%+-])[\w.%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}(?![\w-])/g;
const UUID =
  /(?<![0-9A-Fa-f-])[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}(?![0-9A-Fa-f-])/g;
const IPV4 = /(?<![\w.:])\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?(?![\w.])/g;
/** An IPv6 address: one with `::`, or eight groups, so `10:00:00` stays a time. */
const IPV6 =
  /(?<![\w:])(?=[0-9A-Fa-f:]{0,45}::|(?:[0-9A-Fa-f]{1,4}:){7})(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}(?![\w:])/g;
/** A hash or hex id: eight or more hex characters with a digit among them, standing alone. */
const HEX_ID = /(?<![\w-])(?=[A-Fa-f]{0,127}\d)[0-9A-Fa-f]{8,128}(?![\w-])/g;
const DOUBLE_QUOTED = /"[^"\n]{0,1024}"/g;
/** A single-quoted string, never an apostrophe inside a word (`can't`). */
const SINGLE_QUOTED = /(?<![\w'])'[^'\n]{0,1024}'(?!\w)/g;
/** A number standing alone, or after `_` (`worker_07`); `php8.3` stays. */
const NUMBER = /(?<![A-Za-z0-9.])\d{1,64}(?:\.\d{1,64}){0,8}/g;

const ID_SEGMENT =
  /^(?:\d{1,64}|[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}|(?=[A-Fa-f]{0,127}\d)[0-9A-Fa-f]{8,128}|(?=[A-Za-z]{0,127}\d)[A-Za-z0-9_-]{16,128})$/;

/** A URL path without its query or fragment, each id-like segment as <n>. */
export function normalizePath(path: string): string {
  const end = path.search(/[?#]/);
  return (end < 0 ? path : path.slice(0, end))
    .split('/')
    .map((segment) => (ID_SEGMENT.test(segment) ? '<n>' : segment))
    .join('/');
}

/** A URL's path, normalized; `/` for one without a path. */
function urlPath(url: string): string {
  const slash = url.indexOf('/', url.indexOf('://') + 3);
  return slash < 0 ? '/' : normalizePath(url.slice(slash));
}

export function normalizeMessage(text: string): string {
  return text
    .replace(URL, urlPath)
    .replace(RELEASE, '/releases/<release>/')
    .replace(EMAIL, '<email>')
    .replace(UUID, '<id>')
    .replace(IPV4, '<ip>')
    .replace(IPV6, '<ip>')
    .replace(HEX_ID, '<id>')
    .replace(DOUBLE_QUOTED, '<s>')
    .replace(SINGLE_QUOTED, '<s>')
    .replace(NUMBER, '<n>');
}
