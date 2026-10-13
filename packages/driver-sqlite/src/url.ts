import { suiteError, type ConnectionDraft } from '@suite/contracts';

// `connections.parseUrl` for SQLite (spec 02 §5.4, WP 1.3 item 1): `sqlite://` URLs and plain file paths, pure and
// without I/O. `~` is kept as typed; `connect` expands it, because the home directory is a runtime fact.

export interface ParsedUrl {
  draft: Partial<ConnectionDraft>;
  warnings: string[];
}

const invalid = (why: string) => suiteError('INVALID_INPUT', `Not a valid SQLite URL or path: ${why}`);

const SCHEME = /^sqlite:/i;
const WINDOWS_DRIVE = /^[a-z]:[\\/]/i;
const TRUE_WORDS = new Set(['1', 'true', 'on', 'yes']);
const FALSE_WORDS = new Set(['0', 'false', 'off', 'no']);

/** The query parameters that map to the driver's `options.*` fields. */
const OPTIONS: Record<string, (value: string) => string> = {
  create: (value) => flag(value, 'create'),
  foreignKeys: (value) => flag(value, 'foreignKeys'),
  busyTimeoutMs: (value) => {
    if (!/^\d{1,9}$/.test(value)) throw invalid('busyTimeoutMs is not a number of milliseconds');
    return String(Number(value));
  },
};

function flag(value: string, name: string): string {
  const word = value.toLowerCase();
  if (TRUE_WORDS.has(word) || word === '') return 'true';
  if (FALSE_WORDS.has(word)) return 'false';
  throw invalid(`${name} must be true or false`);
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    throw invalid('the path has a malformed percent-encoding');
  }
}

/** Whether a path is anchored: absolute, a Windows drive or UNC path, `~`, or the in-memory database. */
export function isAnchoredPath(file: string): boolean {
  return (
    file === ':memory:' ||
    file.startsWith('/') ||
    file.startsWith('\\\\') ||
    file === '~' ||
    file.startsWith('~/') ||
    file.startsWith('~\\') ||
    WINDOWS_DRIVE.test(file)
  );
}

/** `sqlite:` followed by `//path`, `///abs/path`, `///C:/path` or `:memory:`, with an optional query string. */
function fromUrl(url: string, warnings: string[]): { file: string; options: Record<string, string> } {
  const rest = url.replace(SCHEME, '');
  const query = rest.indexOf('?');
  const location = query === -1 ? rest : rest.slice(0, query);
  let path = location.startsWith('//') ? location.slice(2) : location;
  // `sqlite:///C:/x.db`: the slash before a drive letter only ends the empty authority.
  if (/^\/[a-z]:[\\/]/i.test(path)) path = path.slice(1);
  const options: Record<string, string> = {};
  if (query !== -1) {
    for (const [name, value] of new URLSearchParams(rest.slice(query + 1))) {
      const read = OPTIONS[name];
      if (read) options[name] = read(value);
      else warnings.push(`The URL parameter ${name} is not supported and is ignored.`);
    }
  }
  return { file: decode(path), options };
}

/** Reads a `sqlite://` URL or a plain file path into a connection draft. */
export function parseSqliteUrl(input: string): ParsedUrl {
  const text = input.trim();
  const warnings: string[] = [];
  let file = text;
  let options: Record<string, string> = {};
  if (SCHEME.test(text)) ({ file, options } = fromUrl(text, warnings));
  else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) throw invalid('only sqlite:// URLs are supported');
  if (file === '') throw invalid('it names no file');
  if (!isAnchoredPath(file))
    warnings.push(`The path ${file} is relative; it resolves against the app's working directory.`);
  const draft: Partial<ConnectionDraft> = { engine: 'sqlite', file };
  if (Object.keys(options).length > 0) draft.options = options;
  return { draft, warnings };
}
