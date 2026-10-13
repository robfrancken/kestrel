import { suiteError, type ConnectionDraft, type SslConfig } from '@suite/contracts';

import type { Flavor } from './flavor';

// `connections.parseUrl` for MySQL and MariaDB (spec 02 §5.4, WP 1.2 item 1): pure, no I/O. The authority is split
// by hand because `URL` rejects a percent-encoded socket path in the host position.

const DEFAULT_PORT = 3306;
/** MySQL Shell / Connector names (`ssl-mode=VERIFY_IDENTITY`) and the libpq-style names the app uses. */
const SSL_MODES: Record<string, SslConfig['mode']> = {
  disabled: 'disable',
  disable: 'disable',
  preferred: 'prefer',
  prefer: 'prefer',
  required: 'require',
  require: 'require',
  verify_ca: 'verify-ca',
  'verify-ca': 'verify-ca',
  verify_identity: 'verify-full',
  'verify-full': 'verify-full',
};

export interface ParsedUrl {
  draft: Partial<ConnectionDraft>;
  warnings: string[];
}

const invalid = (why: string) => suiteError('INVALID_INPUT', `Not a valid MySQL URL: ${why}`);

function decode(text: string, what: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    throw invalid(`the ${what} has a malformed percent-encoding`);
  }
}

function parsePort(text: string): number {
  if (!/^\d{1,5}$/.test(text) || Number(text) < 1 || Number(text) > 65535)
    throw invalid('the port is not a number between 1 and 65535');
  return Number(text);
}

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

export function parseMysqlUrl(url: string, engine: Flavor): ParsedUrl {
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#.*)?$/.exec(url.trim());
  if (!match) throw invalid(`expected ${engine}://user:password@host:port/database`);
  const scheme = (match[1] ?? '').toLowerCase();
  if (scheme !== engine) throw invalid(`the scheme is "${scheme}", expected ${engine}`);
  const authority = match[2] ?? '';
  const path = match[3] ?? '';
  const query = match[4] ?? '';

  const warnings: string[] = [];
  const draft: Partial<ConnectionDraft> = { engine };
  let host: string | null = null;
  let port: number | null = null;
  let user: string | null = null;
  let password: string | null = null;
  let database: string | null = null;
  let socketPath: string | null = null;
  const options: Record<string, string> = {};

  const at = authority.lastIndexOf('@');
  const hostPart = at === -1 ? authority : authority.slice(at + 1);
  if (at !== -1) {
    const userInfo = authority.slice(0, at);
    const colon = userInfo.indexOf(':');
    user = decode(colon === -1 ? userInfo : userInfo.slice(0, colon), 'user') || null;
    if (colon !== -1) password = decode(userInfo.slice(colon + 1), 'password');
  }
  if (hostPart !== '') ({ host, port } = parseHost(hostPart));
  if (path.length > 1) database = decode(path.slice(1), 'database');

  for (const pair of query.split('&').filter(Boolean)) {
    const eq = pair.indexOf('=');
    const key = decode((eq === -1 ? pair : pair.slice(0, eq)).replace(/\+/g, ' '), 'query');
    const value = eq === -1 ? '' : decode(pair.slice(eq + 1).replace(/\+/g, ' '), 'query');
    switch (key) {
      case 'ssl-mode':
      case 'sslMode':
      case 'sslmode': {
        const mode = SSL_MODES[value.toLowerCase()];
        if (mode) draft.ssl = { mode, caFile: null, certFile: null, keyFile: null };
        else warnings.push(`${key}=${value} is not a known TLS mode and is ignored.`);
        break;
      }
      case 'socket':
        socketPath = value;
        break;
      case 'charset':
        options['charset'] = value;
        break;
      case 'allowPublicKeyRetrieval':
        options['allowPublicKeyRetrieval'] = /^(1|true|yes)$/i.test(value) ? 'true' : 'false';
        break;
      default:
        warnings.push(`The URL parameter ${key} is not supported and is ignored.`);
    }
  }

  if (host?.startsWith('/')) socketPath ??= host;
  if (socketPath) {
    draft.socketPath = socketPath;
    draft.host = null;
  } else {
    if (host) draft.host = host;
    if (host !== null || port !== null) draft.port = port ?? DEFAULT_PORT;
  }
  if (user) draft.user = user;
  if (database) draft.database = database;
  if (password !== null) draft.secrets = { dbPassword: password };
  if (Object.keys(options).length > 0) draft.options = options;
  return { draft, warnings };
}
