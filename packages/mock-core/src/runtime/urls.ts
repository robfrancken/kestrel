import { brand } from '@suite/brand';
import { suiteError, type ConnectionDraft, type SslConfig } from '@suite/contracts';

import { DRIVERS } from '../fixtures/drivers';

// connections.parseUrl (spec 02 §5.4, CONN-3): postgres://, postgresql://, mysql://, mariadb://, sqlite://, libsql://,
// clickhouse://, ch://, duckdb://, mssql://, sqlserver:// or a file path, whose extension names the engine (a data file
// is DuckDB's). Query parameters such as sslmode are kept; a password or token goes to the write-only secrets.

const SSL_MODES: SslConfig['mode'][] = ['disable', 'prefer', 'require', 'verify-ca', 'verify-full'];
/**
 * The TLS mode when a URL names none, as each driver reads it: Amazon Redshift's and ClickHouse Cloud's certificates
 * chain to public CAs.
 */
const DEFAULT_TLS: Partial<Record<string, SslConfig['mode']>> = {
  redshift: 'verify-full',
  clickhouse: 'verify-full',
};
const FILE_PATH = /^(\/|~[\\/]|[A-Za-z]:[\\/]|\.{1,2}[\\/])/;
/** A URL parameter name short and plain enough to repeat in a warning: never a token. */
const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_-]{0,23}$/;

export function parseConnectionUrl(url: string): { draft: Partial<ConnectionDraft>; warnings: string[] } {
  const text = url.trim();
  const fileExtension = DRIVERS.find((d) =>
    d.fileExtensions.some((ext) => text.toLowerCase().endsWith(`.${ext}`)),
  );
  if (FILE_PATH.test(text) || (fileExtension && !text.includes('://')))
    return { draft: { engine: fileExtension?.engine ?? 'sqlite', file: text }, warnings: [] };
  // `duckdb://:memory:` isn't a URL to the WHATWG parser.
  if (/^duckdb:/i.test(text)) return duckdbDraft(text);
  // `sqlserver://host;database=x` and `host\instance` aren't URLs to the WHATWG parser either.
  if (/^(mssql|sqlserver):\/\//i.test(text)) return sqlserverDraft(text);
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw suiteError('INVALID_INPUT', 'That is not a connection URL or a file path');
  }
  const scheme = parsed.protocol.replace(/:$/, '');
  const driver = DRIVERS.find((d) => d.urlSchemes.includes(scheme));
  if (!driver) throw suiteError('INVALID_INPUT', `${brand.name} does not support ${scheme}:// URLs`);
  const decode = (value: string): string | null => (value === '' ? null : decodeURIComponent(value));
  if (driver.engine === 'sqlite')
    return {
      draft: { engine: 'sqlite', file: decodeURIComponent(parsed.host + parsed.pathname) },
      warnings: [],
    };
  if (driver.engine === 'libsql') return libsqlDraft(parsed);
  if (driver.engine === 'clickhouse') return clickhouseDraft(parsed);
  const warnings: string[] = [];
  const draft: Partial<ConnectionDraft> = {
    engine: driver.engine,
    host: decode(parsed.hostname.replace(/^\[|\]$/g, '')),
    port: parsed.port === '' ? driver.defaultPort : Number(parsed.port),
    database: decode(parsed.pathname.replace(/^\/+/, '')),
    user: decode(parsed.username),
  };
  if (parsed.password !== '') draft.secrets = { dbPassword: decodeURIComponent(parsed.password) };
  const defaultMode = DEFAULT_TLS[driver.engine] ?? 'prefer';
  const ssl: SslConfig = { mode: defaultMode, caFile: null, certFile: null, keyFile: null };
  const options: Record<string, string> = {};
  const declared = new Set(driver.fields.map((f) => f.key));
  for (const [key, value] of parsed.searchParams) {
    if (key === 'sslmode') {
      const mode = SSL_MODES.find((m) => m === value);
      if (mode) ssl.mode = mode;
      else warnings.push(`Unknown sslmode "${value}"; using "${defaultMode}".`);
    } else if (key === 'sslrootcert') ssl.caFile = value;
    else if (key === 'sslcert') ssl.certFile = value;
    else if (key === 'sslkey') ssl.keyFile = value;
    else if (declared.has(`options.${key}`)) options[key] = value;
    else warnings.push(`Ignored the "${key}" parameter.`);
  }
  draft.ssl = ssl;
  if (Object.keys(options).length > 0) draft.options = options;
  return { draft, warnings };
}

/** libsql://host[:port][?tls=0][&authToken=…], as @suite/driver-libsql reads it (WP 5.7): the token to the secrets. */
function libsqlDraft(parsed: URL): { draft: Partial<ConnectionDraft>; warnings: string[] } {
  const tls = parsed.searchParams.get('tls') !== '0';
  const token = parsed.searchParams.get('authToken');
  const draft: Partial<ConnectionDraft> = {
    engine: 'libsql',
    host: parsed.hostname.replace(/^\[|\]$/g, ''),
    port: parsed.port === '' ? null : Number(parsed.port),
    ssl: { mode: tls ? 'verify-full' : 'disable', caFile: null, certFile: null, keyFile: null },
  };
  if (token) draft.secrets = { dbPassword: token };
  // A token pasted without `authToken=` arrives as a key: only short plain keys are named, the rest counted.
  const ignored = [...parsed.searchParams.keys()].filter((key) => key !== 'tls' && key !== 'authToken');
  return { draft, warnings: ignoredWarnings(ignored) };
}

/** A ClickHouse setting's name, as @suite/driver-clickhouse checks it. */
const CLICKHOUSE_SETTING = /^[A-Za-z_][A-Za-z0-9_]*$/;
/**
 * The names the ClickHouse driver keeps out of a connection's settings that matter here: credentials and the request's
 * own parameters (the driver lists more, the output settings it sets itself).
 */
const CLICKHOUSE_RESERVED = new Set([
  'user',
  'password',
  'quota_key',
  'database',
  'role',
  'readonly',
  'query',
  'query_id',
  'session_id',
  'default_format',
]);
const isClickhouseReserved = (key: string): boolean =>
  CLICKHOUSE_RESERVED.has(key.toLowerCase()) || key.toLowerCase().startsWith('param_');

/**
 * clickhouse:// or ch://[user[:password]@]host[:port][/database][?secure=false&name=value…], as
 * @suite/driver-clickhouse reads it (WP 5.5): the password to the secrets, the other settings to options.settings.
 */
function clickhouseDraft(parsed: URL): { draft: Partial<ConnectionDraft>; warnings: string[] } {
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (host === '') throw suiteError('INVALID_INPUT', 'The URL names no host');
  let secure = true;
  const settings: string[] = [];
  const ignored: string[] = [];
  for (const [key, value] of parsed.searchParams) {
    if (key === 'secure' && (value === 'true' || value === 'false')) secure = value === 'true';
    else if (CLICKHOUSE_SETTING.test(key) && !isClickhouseReserved(key)) settings.push(`${key}=${value}`);
    else ignored.push(key);
  }
  const draft: Partial<ConnectionDraft> = {
    engine: 'clickhouse',
    host,
    port: parsed.port === '' ? null : Number(parsed.port),
    ssl: {
      mode: secure ? (DEFAULT_TLS['clickhouse'] ?? 'verify-full') : 'disable',
      caFile: null,
      certFile: null,
      keyFile: null,
    },
  };
  if (parsed.username !== '') draft.user = decodeURIComponent(parsed.username);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (database !== '') draft.database = database;
  if (settings.length > 0) draft.options = { settings: settings.join('\n') };
  if (parsed.password !== '') draft.secrets = { dbPassword: decodeURIComponent(parsed.password) };
  return { draft, warnings: ignoredWarnings(ignored) };
}

/** A warning per short plain key, and a count of the rest: a pasted secret arrives as a key, never repeated. */
function ignoredWarnings(ignored: string[]): string[] {
  const named = ignored.filter((key) => SAFE_KEY.test(key));
  const warnings = named.map((key) => `The URL parameter “${key}” was ignored.`);
  const others = ignored.length - named.length;
  if (others > 0) warnings.push(`${others} other URL parameter${others === 1 ? ' was' : 's were'} ignored.`);
  return warnings;
}

/** duckdb://:memory:, duckdb:///abs/path or duckdb:///C:/path, with ?create, as @suite/driver-duckdb reads it (WP 5.4). */
function duckdbDraft(url: string): { draft: Partial<ConnectionDraft>; warnings: string[] } {
  const rest = url.replace(/^duckdb:/i, '');
  const query = rest.indexOf('?');
  const location = query === -1 ? rest : rest.slice(0, query);
  let file = location.startsWith('//') ? location.slice(2) : location;
  if (/^\/[a-z]:[\\/]/i.test(file)) file = file.slice(1);
  const draft: Partial<ConnectionDraft> = { engine: 'duckdb', file: decodeURIComponent(file) };
  const create = query === -1 ? null : new URLSearchParams(rest.slice(query + 1)).get('create');
  if (create !== null)
    draft.options = { create: String(create === '' || create === 'true' || create === '1') };
  return { draft, warnings: [] };
}

const SQLSERVER_ENCRYPT: Record<string, 'on' | 'off' | 'strict'> = {
  true: 'on',
  yes: 'on',
  mandatory: 'on',
  '1': 'on',
  false: 'off',
  no: 'off',
  optional: 'off',
  '0': 'off',
  strict: 'strict',
};

/**
 * mssql://user:password@host[:port][/database][?…] and sqlserver://host[:port][;key=value…], as
 * @suite/driver-sqlserver reads them (WP 5.3 plan §2.2): the password to the secrets, a named instance dropped for its
 * port, and no key after the password named, since it may be the rest of the password. The mock reads no braced value.
 */
function sqlserverDraft(url: string): { draft: Partial<ConnectionDraft>; warnings: string[] } {
  const [, rest = '', properties = ''] = /^[a-z]+:\/\/([^;]*)(?:;(.*))?$/is.exec(url) ?? [];
  const [, authority = '', path = '', query = ''] = /^([^/?#]*)([^?#]*)(?:\?([^#]*))?/.exec(rest) ?? [];
  const at = authority.lastIndexOf('@');
  const [userText = '', ...passwordParts] = at === -1 ? [] : authority.slice(0, at).split(':');
  const [, hostText = '', portText] = /^(\[[^\]]*\]|[^:]*)(?::(\d+))?$/.exec(authority.slice(at + 1)) ?? [];
  /** A pair without `=` is a bare word, which may be part of a password: kept nameless, so no warning echoes it. */
  const pair = (text: string): [string, string] =>
    text.includes('=') ? [text.slice(0, text.indexOf('=')), text.slice(text.indexOf('=') + 1)] : ['', ''];
  const pairs = [
    ...query
      .split('&')
      .filter(Boolean)
      .map((text) => pair(text).map((part) => decodeURIComponent(part.replace(/\+/g, ' ')))),
    ...properties
      .split(';')
      .filter((text) => text.trim() !== '')
      .map(pair),
  ];
  const draft: Partial<ConnectionDraft> = { engine: 'sqlserver' };
  const warnings: string[] = [];
  let password = passwordParts.length > 0 ? decodeURIComponent(passwordParts.join(':')) : null;
  let database = path.length > 1 ? decodeURIComponent(path.slice(1)) : null;
  let user = userText === '' ? null : decodeURIComponent(userText);
  let encrypt: 'on' | 'off' | 'strict' = 'on';
  let trust = false;
  let afterPassword = false;
  for (const [key = '', value = ''] of pairs) {
    const name = key.trim();
    switch (name.toLowerCase()) {
      case 'database':
      case 'databasename':
      case 'initial catalog':
        database = value || null;
        break;
      case 'user':
      case 'username':
      case 'user id':
        user = value || null;
        break;
      case 'password':
        password = value;
        afterPassword = true;
        break;
      case 'encrypt':
        encrypt = SQLSERVER_ENCRYPT[value.toLowerCase()] ?? encrypt;
        break;
      case 'trustservercertificate':
        trust = /^(true|yes|1)$/i.test(value);
        break;
      case '':
        warnings.push(
          "Text after a ';' in the URL has no key=value and is ignored. A value that holds ';' goes in braces: password={…}.",
        );
        break;
      default:
        warnings.push(
          afterPassword
            ? "A parameter after the password is not supported and is ignored. A password that holds ';' goes in braces: password={…}."
            : `The URL parameter ${name} is not supported and is ignored.`,
        );
    }
  }
  const host = decodeURIComponent(hostText.replace(/^\[(.*)\]$/, '$1'));
  const slash = host.indexOf('\\');
  if (slash !== -1) warnings.push("Named instances are reached by their port: enter the instance's port.");
  if (host !== '') {
    draft.host = slash === -1 ? host : host.slice(0, slash);
    draft.port = portText === undefined ? 1433 : Number(portText);
  }
  if (user) draft.user = user;
  if (database) draft.database = database;
  const mode = encrypt === 'off' ? 'disable' : trust && encrypt !== 'strict' ? 'require' : 'verify-full';
  draft.ssl = { mode, caFile: null, certFile: null, keyFile: null };
  if (encrypt === 'strict') draft.options = { strictEncryption: 'true' };
  if (password !== null) draft.secrets = { dbPassword: password };
  return { draft, warnings: [...new Set(warnings)] };
}
