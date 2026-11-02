import { suiteError, type ConnectionDraft } from '@suite/contracts';
import type { ExternalEngineInfo } from '@suite/driver-api/protocol';

// A connection URL for an external engine (WP 5.1 §3.4.4): `scheme://[user[:password]@]host[:port][/database]
// [?key=value&…]`, read by the core with the engine's declared fields, since parseUrl is synchronous and runs with no
// process. Only the fields the manifest declares are set, and each query key only when `options.<key>` is one. Every
// other part is a warning that names the part, never its value. Nothing here sets a tunnel, TLS files, auth or a
// pre-connect command (E16).

export function parseExternalUrl(
  url: string,
  info: Pick<ExternalEngineInfo, 'displayName' | 'fields' | 'urlSchemes'>,
): { draft: Partial<ConnectionDraft>; warnings: string[] } {
  if (info.urlSchemes.length === 0)
    throw suiteError('UNSUPPORTED', `${info.displayName} has no connection URLs`);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw suiteError('INVALID_INPUT', 'Not a valid URL');
  }
  const scheme = parsed.protocol.replace(/:$/, '');
  if (!info.urlSchemes.includes(scheme))
    throw suiteError('INVALID_INPUT', `Expected a ${info.urlSchemes.map((s) => `${s}://`).join(' or ')} URL`);
  const declared = new Set<string>(info.fields.map((field) => field.key));
  const draft: Partial<ConnectionDraft> = {};
  const warnings: string[] = [];
  const decode = (text: string): string => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  const take = (part: string, key: string, value: string, set: () => void): void => {
    if (value === '') return;
    if (declared.has(key)) set();
    else warnings.push(`The URL’s ${part} was ignored: ${info.displayName} has no such field.`);
  };

  take('host', 'host', parsed.hostname, () => (draft.host = parsed.hostname));
  take('port', 'port', parsed.port, () => (draft.port = Number(parsed.port)));
  take('user', 'user', parsed.username, () => (draft.user = decode(parsed.username)));
  take(
    'password',
    'password',
    parsed.password,
    () => (draft.secrets = { dbPassword: decode(parsed.password) }),
  );
  const database = decode(parsed.pathname.replace(/^\/+/, ''));
  take('database', 'database', database, () => (draft.database = database));
  const options: Record<string, string> = {};
  for (const [key, value] of parsed.searchParams)
    if (declared.has(`options.${key}`) && !Object.hasOwn(options, key)) options[key] = value;
    else warnings.push(`The URL’s option ${JSON.stringify(key.slice(0, 64))} was ignored.`);
  if (Object.keys(options).length > 0) draft.options = options;
  if (parsed.hash !== '') warnings.push('The URL’s fragment was ignored.');
  return { draft, warnings };
}
