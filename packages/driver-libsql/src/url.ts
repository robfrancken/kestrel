import { suiteError, type ConnectionDraft } from '@suite/contracts';

// libsql:// URLs (WP 5.7 plan §2.3), as Turso's dashboard and the official clients write them:
// libsql://<host>[:<port>][/][?tls=0|1][&authToken=<token>]. Pure: no I/O. The token goes into the draft's secrets
// only, as a Postgres URL's password does; anything else the URL carries is dropped, with a warning.

/** A URL parameter name short and plain enough to repeat in a warning: never a token. */
const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_-]{0,23}$/;

const invalid = (message: string) =>
  suiteError('INVALID_INPUT', message, { hint: 'A libSQL URL looks like libsql://mydb-myorg.turso.io' });

export function parseLibsqlUrl(url: string): { draft: Partial<ConnectionDraft>; warnings: string[] } {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw invalid('That is not a libSQL URL');
  }
  if (parsed.protocol !== 'libsql:') throw invalid(`${parsed.protocol}// URLs are not libSQL URLs`);
  const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1');
  if (host === '') throw invalid('The URL names no host');
  const warnings: string[] = [];
  if (parsed.username !== '' || parsed.password !== '')
    warnings.push('The user name and password in the URL were ignored: a libSQL server takes an auth token.');
  if (parsed.pathname !== '' && parsed.pathname !== '/') warnings.push('The path in the URL was ignored.');
  if (parsed.hash !== '') warnings.push('The fragment in the URL was ignored.');
  let tls = true;
  let token: string | null = null;
  let unnamed = 0;
  for (const [key, value] of parsed.searchParams) {
    if (key === 'tls' && (value === '0' || value === '1')) tls = value === '1';
    else if (key === 'authToken' && value !== '') token = value;
    // A token pasted without `authToken=` arrives as a key: only short plain keys are repeated, the rest counted.
    else if (SAFE_KEY.test(key)) warnings.push(`The URL parameter “${key}” was ignored.`);
    else unnamed++;
  }
  if (unnamed > 0)
    warnings.push(
      unnamed === 1 ? '1 other URL parameter was ignored.' : `${unnamed} other URL parameters were ignored.`,
    );
  const port = parsed.port === '' ? null : Number(parsed.port);
  if (!tls && port === null) throw invalid('A libsql:// URL with ?tls=0 must give a port');
  const draft: Partial<ConnectionDraft> = {
    engine: 'libsql',
    host,
    port,
    ssl: { mode: tls ? 'verify-full' : 'disable', caFile: null, certFile: null, keyFile: null },
  };
  if (token !== null) draft.secrets = { dbPassword: token };
  return { draft, warnings };
}
