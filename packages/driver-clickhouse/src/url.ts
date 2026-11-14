import { suiteError, type ConnectionDraft } from '@suite/contracts';

import { isDriverSetting, SETTING_NAME } from './settings';

// clickhouse:// and ch:// URLs (WP 5.5 plan §2.2, Q12):
// clickhouse://[user[:password]@]host[:port][/database][?secure=true|false&name=value…]. Pure: no I/O. The password
// goes into the draft's secrets only. Every other query key that is a setting's name becomes a line of
// options.settings, unless the driver owns it; each dropped key is warned about by name, never by value. https:// and
// http:// URLs aren't claimed: every pasted web URL would become a ClickHouse connection.

/** A parameter name short and plain enough to repeat in a warning. */
const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;
const SCHEMES = new Set(['clickhouse:', 'ch:']);

const invalid = (message: string) =>
  suiteError('INVALID_INPUT', message, {
    hint: 'A ClickHouse URL looks like clickhouse://user@host:8443/database',
  });

const decoded = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    throw invalid('The URL has a broken %-escape');
  }
};

export function parseClickhouseUrl(url: string): { draft: Partial<ConnectionDraft>; warnings: string[] } {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw invalid('That is not a ClickHouse URL');
  }
  if (!SCHEMES.has(parsed.protocol)) throw invalid(`${parsed.protocol}// URLs are not ClickHouse URLs`);
  const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1');
  if (host === '') throw invalid('The URL names no host');
  const path = decoded(parsed.pathname.replace(/^\//, ''));
  if (path.includes('/')) throw invalid('A ClickHouse URL names one database after the host');
  const warnings: string[] = [];
  if (parsed.hash !== '') warnings.push('The fragment in the URL was ignored.');
  let secure = true;
  const settings: string[] = [];
  let unnamed = 0;
  for (const [key, value] of parsed.searchParams) {
    if (key === 'secure' && (value === 'true' || value === 'false')) secure = value === 'true';
    else if (SETTING_NAME.test(key) && !isDriverSetting(key)) settings.push(`${key}=${value}`);
    else if (SAFE_KEY.test(key)) warnings.push(`The URL parameter “${key}” was ignored.`);
    else unnamed++;
  }
  if (unnamed > 0)
    warnings.push(
      unnamed === 1 ? '1 other URL parameter was ignored.' : `${unnamed} other URL parameters were ignored.`,
    );
  const draft: Partial<ConnectionDraft> = {
    engine: 'clickhouse',
    host,
    port: parsed.port === '' ? null : Number(parsed.port),
    ssl: { mode: secure ? 'verify-full' : 'disable', caFile: null, certFile: null, keyFile: null },
  };
  if (parsed.username !== '') draft.user = decoded(parsed.username);
  if (path !== '') draft.database = path;
  if (settings.length > 0) draft.options = { settings: settings.join('\n') };
  if (parsed.password !== '') draft.secrets = { dbPassword: decoded(parsed.password) };
  return { draft, warnings };
}
