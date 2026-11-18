import { suiteError, type ConnectionDraft, type SslConfig } from '@suite/contracts';

// `connections.parseUrl` for SQL Server (WP 5.3 plan §2.2), pure and without I/O. Two forms: the URL form
// (`mssql://user:password@host:port/database?encrypt=…`) and the JDBC and Prisma form
// (`sqlserver://host:port;database=…;user=…`). Both are read by one parser: `;key=value` pairs may follow either,
// and a value in braces (`{a;b}}c}`) may hold `;` and a doubled `}`. The password goes into secrets only.

export interface ParsedUrl {
  draft: Partial<ConnectionDraft>;
  warnings: string[];
}

export const DEFAULT_PORT = 1433;
const SCHEMES = new Set(['mssql', 'sqlserver']);
const NAMED_INSTANCE_WARNING = "Named instances are reached by their port: enter the instance's port.";
const BARE_WORD_WARNING =
  "Text after a ';' in the URL has no key=value and is ignored. A value that holds ';' goes in braces: password={…}.";
/** A key after the password may be the rest of a password that holds `;`, so it is never named. */
const AFTER_PASSWORD_WARNING =
  "A parameter after the password is not supported and is ignored. A password that holds ';' goes in braces: password={…}.";

const invalid = (why: string) => suiteError('INVALID_INPUT', `Not a valid SQL Server URL: ${why}`);

function decoded(text: string, what: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    throw invalid(`the ${what} has a malformed percent-encoding`);
  }
}

/** The `;key=value` pairs after the authority, with JDBC's braced values. */
function properties(text: string): [string, string][] {
  const pairs: [string, string][] = [];
  let i = 0;
  while (i < text.length) {
    const eq = text.indexOf('=', i);
    const semi = text.indexOf(';', i);
    if (eq === -1 || (semi !== -1 && semi < eq)) {
      // A bare word (`;foo;`), which may be part of an unbraced password: kept nameless, so no warning echoes it.
      const end = semi === -1 ? text.length : semi;
      if (text.slice(i, end).trim() !== '') pairs.push(['', '']);
      i = end + 1;
      continue;
    }
    const key = text.slice(i, eq).trim();
    let value = '';
    let j = eq + 1;
    if (text[j] === '{') {
      for (j++; ; j++) {
        if (j >= text.length) throw invalid(`the value of ${key} has no closing brace`);
        if (text[j] === '}') {
          if (text[j + 1] !== '}') break;
          j++;
        }
        value += text[j];
      }
      j++;
      const end = text.indexOf(';', j);
      j = end === -1 ? text.length : end;
    } else {
      const end = text.indexOf(';', j);
      value = text.slice(j, end === -1 ? text.length : end);
      j = end === -1 ? text.length : end;
    }
    pairs.push([key, value]);
    i = j + 1;
  }
  return pairs;
}

/** `host`, `host:port` or `[ipv6]:port`. */
function hostAndPort(text: string): { host: string; port: number | null } {
  const match = /^(\[[^\]]*\]|[^:]*)(?::(.*))?$/.exec(text);
  const host = (match?.[1] ?? '').replace(/^\[(.*)\]$/, '$1');
  const port = match?.[2];
  if (port === undefined || port === '') return { host: decoded(host, 'host'), port: null };
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    throw invalid('the port is not a number between 1 and 65535');
  return { host: decoded(host, 'host'), port: Number(port) };
}

type Encrypt = 'on' | 'off' | 'strict';
const ENCRYPT: Record<string, Encrypt> = {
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
const TRUE = /^(true|yes|1)$/i;

/** Reads a `mssql://` or `sqlserver://` URL into a connection draft. */
export function parseSqlserverUrl(input: string): ParsedUrl {
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^;]*)(?:;(.*))?$/is.exec(input.trim());
  if (!match || !SCHEMES.has((match[1] ?? '').toLowerCase()))
    throw invalid('expected mssql://user:password@host:port/database or sqlserver://host:port;database=…');
  const head = /^([^/?#]*)([^?#]*)(?:\?([^#]*))?/.exec(match[2] ?? '');
  const authority = head?.[1] ?? '';
  const warnings: string[] = [];
  let user: string | null = null;
  let password: string | null = null;
  let database: string | null = null;
  const at = authority.lastIndexOf('@');
  if (at !== -1) {
    const userInfo = authority.slice(0, at);
    const colon = userInfo.indexOf(':');
    user = decoded(colon === -1 ? userInfo : userInfo.slice(0, colon), 'user') || null;
    if (colon !== -1) password = decoded(userInfo.slice(colon + 1), 'password');
  }
  const { port, ...parsed } = hostAndPort(authority.slice(at + 1));
  let { host } = parsed;
  const path = head?.[2] ?? '';
  if (path.length > 1) database = decoded(path.slice(1), 'database');

  const pairs: [string, string][] = [];
  for (const pair of (head?.[3] ?? '').split('&').filter(Boolean)) {
    const eq = pair.indexOf('=');
    const plus = (text: string) => decoded(text.replace(/\+/g, ' '), 'query');
    pairs.push(eq === -1 ? [plus(pair), ''] : [plus(pair.slice(0, eq)), plus(pair.slice(eq + 1))]);
  }
  pairs.push(...properties(match[3] ?? ''));

  let encrypt: Encrypt = 'on';
  let trust = false;
  let afterPassword = false;
  const warn = (warning: string) => {
    if (!warnings.includes(warning)) warnings.push(warning);
  };
  for (const [key, value] of pairs) {
    switch (key.toLowerCase()) {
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
      case 'encrypt': {
        const mode = ENCRYPT[value.toLowerCase()];
        if (mode) encrypt = mode;
        else warnings.push(`The URL parameter ${key} has a value that is not supported and is ignored.`);
        break;
      }
      case 'trustservercertificate':
        trust = TRUE.test(value);
        break;
      case '':
        warn(BARE_WORD_WARNING);
        break;
      default:
        warn(
          afterPassword
            ? AFTER_PASSWORD_WARNING
            : `The URL parameter ${key} is not supported and is ignored.`,
        );
    }
  }

  const slash = host.indexOf('\\');
  if (slash !== -1) {
    host = host.slice(0, slash);
    warnings.push(NAMED_INSTANCE_WARNING);
  }
  let mode: SslConfig['mode'] = encrypt === 'off' ? 'disable' : trust ? 'require' : 'verify-full';
  if (encrypt === 'strict' && trust) {
    mode = 'verify-full';
    warnings.push('trustServerCertificate is ignored: strict encryption always checks the certificate.');
  }

  const draft: Partial<ConnectionDraft> = { engine: 'sqlserver' };
  if (host) {
    draft.host = host;
    draft.port = port ?? DEFAULT_PORT;
  } else if (port !== null) draft.port = port;
  if (user) draft.user = user;
  if (database) draft.database = database;
  draft.ssl = { mode, caFile: null, certFile: null, keyFile: null };
  if (encrypt === 'strict') draft.options = { strictEncryption: 'true' };
  if (password !== null) draft.secrets = { dbPassword: password };
  return { draft, warnings };
}
