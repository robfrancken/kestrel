import { suiteError, type ConnectionDraft, type SslConfig } from '@suite/contracts';

// `connections.parseUrl` for Postgres (spec 02 §5.4, WP 1.1 item 1): libpq-style URLs, pure and without I/O.
// The authority is split by hand because `URL` rejects multi-host lists and Unix socket paths.

/**
 * Each scheme's engine, default port and TLS mode when the URL names none (WP 5.6 plan Q5): `cockroachdb://` is
 * CockroachDB's, and `redshift://` Amazon Redshift's, verified by default since its certificates chain to public CAs.
 */
const SCHEMES: ReadonlyMap<string, { engine: string; port: number; tls?: SslConfig['mode'] }> = new Map([
  ['postgres', { engine: 'postgres', port: 5432 }],
  ['postgresql', { engine: 'postgres', port: 5432 }],
  ['cockroachdb', { engine: 'cockroachdb', port: 26257 }],
  ['redshift', { engine: 'redshift', port: 5439, tls: 'verify-full' }],
]);
const SSL_MODES: readonly SslConfig['mode'][] = ['disable', 'prefer', 'require', 'verify-ca', 'verify-full'];
/** Settings in the `options` parameter that map to the driver's own connection fields. */
const OPTION_FIELDS: Record<string, string> = { search_path: 'search_path', timezone: 'timezone' };

export interface ParsedUrl {
  draft: Partial<ConnectionDraft>;
  warnings: string[];
}

const invalid = (why: string) => suiteError('INVALID_INPUT', `Not a valid Postgres URL: ${why}`);

function decode(text: string, what: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    throw invalid(`the ${what} has a malformed percent-encoding`);
  }
}

function parsePort(text: string): number {
  if (!/^\d{1,5}$/.test(text) || Number(text) < 1 || Number(text) > 65535)
    throw invalid('the port is not a number');
  return Number(text);
}

/** `host[:port]` or `[ipv6][:port]`; the host may be a percent-encoded socket path. */
function parseHost(text: string): { host: string; port: number | null } {
  const bracketed = /^\[([^\]]+)\](?::(.*))?$/.exec(text);
  if (bracketed) {
    const port = bracketed[2];
    return { host: bracketed[1] ?? '', port: port ? parsePort(port) : null };
  }
  const colon = text.lastIndexOf(':');
  if (colon === -1) return { host: decode(text, 'host'), port: null };
  const port = text.slice(colon + 1);
  return { host: decode(text.slice(0, colon), 'host'), port: port ? parsePort(port) : null };
}

/** Splits libpq's `options` value (`-c key=value`, `--key=value`) into settings. */
function parseOptions(text: string): [string, string][] {
  const settings: [string, string][] = [];
  const words = text.trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? '';
    let setting: string | undefined;
    if (word === '-c') setting = words[++i];
    else if (word.startsWith('-c')) setting = word.slice(2);
    else if (word.startsWith('--')) setting = word.slice(2);
    const eq = setting?.indexOf('=') ?? -1;
    if (setting && eq > 0) settings.push([setting.slice(0, eq), setting.slice(eq + 1)]);
  }
  return settings;
}

export function parsePostgresUrl(url: string): ParsedUrl {
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#.*)?$/.exec(url.trim());
  if (!match) throw invalid('expected postgres://user:password@host:port/database');
  const scheme = (match[1] ?? '').toLowerCase();
  const known = SCHEMES.get(scheme);
  if (!known)
    throw invalid(`the scheme is "${scheme}", expected postgres, postgresql, cockroachdb or redshift`);
  const authority = match[2] ?? '';
  const path = match[3] ?? '';
  const query = match[4] ?? '';

  const warnings: string[] = [];
  const draft: Partial<ConnectionDraft> = { engine: known.engine };
  let host: string | null = null;
  let port: number | null = null;
  let user: string | null = null;
  let password: string | null = null;
  let database: string | null = null;

  const at = authority.lastIndexOf('@');
  const hostList = at === -1 ? authority : authority.slice(at + 1);
  if (at !== -1) {
    const userInfo = authority.slice(0, at);
    const colon = userInfo.indexOf(':');
    user = decode(colon === -1 ? userInfo : userInfo.slice(0, colon), 'user') || null;
    if (colon !== -1) password = decode(userInfo.slice(colon + 1), 'password');
  }
  if (hostList !== '') {
    const hosts = hostList.split(',').map(parseHost);
    const first = hosts[0];
    if (first) ({ host, port } = first);
    if (hosts.length > 1)
      warnings.push(
        `This URL lists ${hosts.length} hosts. Only the first one, ${host ?? ''}, is used; the others are ignored.`,
      );
  }
  if (path.length > 1) database = decode(path.slice(1), 'database');

  const options: Record<string, string> = {};
  for (const pair of query.split('&').filter(Boolean)) {
    const eq = pair.indexOf('=');
    const key = decode((eq === -1 ? pair : pair.slice(0, eq)).replace(/\+/g, ' '), 'query');
    const value = eq === -1 ? '' : decode(pair.slice(eq + 1).replace(/\+/g, ' '), 'query');
    switch (key) {
      case 'host':
        host = value.split(',')[0] ?? value;
        break;
      case 'port':
        port = parsePort(value.split(',')[0] ?? value);
        break;
      case 'user':
        user = value;
        break;
      case 'password':
        password = value;
        break;
      case 'dbname':
        database = value;
        break;
      case 'sslmode':
        if ((SSL_MODES as readonly string[]).includes(value)) {
          draft.ssl = { mode: value as SslConfig['mode'], caFile: null, certFile: null, keyFile: null };
        } else if (value === 'allow') {
          draft.ssl = { mode: 'prefer', caFile: null, certFile: null, keyFile: null };
          warnings.push('sslmode=allow is read as prefer: TLS is tried first.');
        } else {
          warnings.push(`sslmode=${value} is not a known TLS mode and is ignored.`);
        }
        break;
      case 'application_name':
        warnings.push('application_name is ignored: the app always identifies itself by its own name.');
        break;
      case 'options':
        for (const [name, setting] of parseOptions(value)) {
          const field = OPTION_FIELDS[name.toLowerCase()];
          if (field) options[field] = setting;
          else warnings.push(`The server setting ${name} in options is not supported and is ignored.`);
        }
        break;
      default:
        warnings.push(`The URL parameter ${key} is not supported and is ignored.`);
    }
  }

  if (host?.startsWith('/')) {
    draft.socketPath = host;
    draft.host = null;
  } else if (host) {
    draft.host = host;
  }
  if (host !== null || port !== null) draft.port = port ?? known.port;
  if (known.tls && !draft.ssl) draft.ssl = { mode: known.tls, caFile: null, certFile: null, keyFile: null };
  if (user) draft.user = user;
  if (database) draft.database = database;
  if (password !== null) draft.secrets = { dbPassword: password };
  if (Object.keys(options).length > 0) draft.options = options;
  return { draft, warnings };
}
