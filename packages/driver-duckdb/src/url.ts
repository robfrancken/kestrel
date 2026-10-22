import { suiteError, type ConnectionDraft } from '@suite/contracts';

import { flag } from './options';

// `connections.parseUrl` for DuckDB (WP 5.4): `duckdb://` URLs and plain file paths, pure and without I/O. The draft
// always names the engine, so Quick connect never takes a DuckDB or data file for SQLite.

export interface ParsedUrl {
  draft: Partial<ConnectionDraft>;
  warnings: string[];
}

const invalid = (why: string) => suiteError('INVALID_INPUT', `Not a valid DuckDB URL or path: ${why}`);

const SCHEME = /^duckdb:/i;
const WINDOWS_DRIVE = /^[a-z]:[\\/]/i;

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    throw invalid('the path has a malformed percent-encoding');
  }
}

/** Whether a path is anchored: absolute, a Windows drive or UNC path, or the in-memory database. */
const isAnchored = (file: string): boolean =>
  file === ':memory:' || file.startsWith('/') || file.startsWith('\\\\') || WINDOWS_DRIVE.test(file);

/** `duckdb:` followed by `//:memory:`, `///abs/path` or `///C:/path`, with an optional query string. */
function fromUrl(url: string, warnings: string[]): { file: string; options: Record<string, string> } {
  const rest = url.replace(SCHEME, '');
  const query = rest.indexOf('?');
  const location = query === -1 ? rest : rest.slice(0, query);
  let path = location.startsWith('//') ? location.slice(2) : location;
  // `duckdb:///C:/x.duckdb`: the slash before a drive letter only ends the empty authority.
  if (/^\/[a-z]:[\\/]/i.test(path)) path = path.slice(1);
  const options: Record<string, string> = {};
  if (query !== -1) {
    for (const [name, value] of new URLSearchParams(rest.slice(query + 1))) {
      if (name === 'create') {
        try {
          options['create'] = String(flag(value === '' ? 'true' : value, false, 'create'));
        } catch {
          throw invalid('create must be true or false');
        }
      } else warnings.push(`The URL parameter ${name} is not supported and is ignored.`);
    }
  }
  return { file: decode(path), options };
}

/** Reads a `duckdb://` URL or a plain file path into a connection draft. */
export function parseDuckdbUrl(input: string): ParsedUrl {
  const text = input.trim();
  const warnings: string[] = [];
  let file = text;
  let options: Record<string, string> = {};
  if (SCHEME.test(text)) ({ file, options } = fromUrl(text, warnings));
  else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) throw invalid('only duckdb:// URLs are supported');
  if (file === '') throw invalid('it names no file');
  if (!isAnchored(file))
    warnings.push(`The path ${file} is relative; it resolves against the app's working directory.`);
  const draft: Partial<ConnectionDraft> = { engine: 'duckdb', file };
  if (Object.keys(options).length > 0) draft.options = options;
  return { draft, warnings };
}
