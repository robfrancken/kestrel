import { brand } from '@suite/brand';
import { suiteError, type ConnectionDraft, type SslConfig } from '@suite/contracts';

import { DRIVERS } from '../fixtures/drivers';

// connections.parseUrl (spec 02 §5.4, CONN-3): postgres://, postgresql://, mysql://, mariadb://, sqlite:// or a file
// path. Query parameters such as sslmode are kept; a password goes to the write-only secrets.

const SSL_MODES: SslConfig['mode'][] = ['disable', 'prefer', 'require', 'verify-ca', 'verify-full'];
const FILE_PATH = /^(\/|~[\\/]|[A-Za-z]:[\\/]|\.{1,2}[\\/])/;

export function parseConnectionUrl(url: string): { draft: Partial<ConnectionDraft>; warnings: string[] } {
  const text = url.trim();
  const fileExtension = DRIVERS.find((d) =>
    d.fileExtensions.some((ext) => text.toLowerCase().endsWith(`.${ext}`)),
  );
  if (FILE_PATH.test(text) || (fileExtension && !text.includes('://')))
    return { draft: { engine: fileExtension?.engine ?? 'sqlite', file: text }, warnings: [] };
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
  const warnings: string[] = [];
  const draft: Partial<ConnectionDraft> = {
    engine: driver.engine,
    host: decode(parsed.hostname.replace(/^\[|\]$/g, '')),
    port: parsed.port === '' ? driver.defaultPort : Number(parsed.port),
    database: decode(parsed.pathname.replace(/^\/+/, '')),
    user: decode(parsed.username),
  };
  if (parsed.password !== '') draft.secrets = { dbPassword: decodeURIComponent(parsed.password) };
  const ssl: SslConfig = { mode: 'prefer', caFile: null, certFile: null, keyFile: null };
  const options: Record<string, string> = {};
  const declared = new Set(driver.fields.map((f) => f.key));
  for (const [key, value] of parsed.searchParams) {
    if (key === 'sslmode') {
      const mode = SSL_MODES.find((m) => m === value);
      if (mode) ssl.mode = mode;
      else warnings.push(`Unknown sslmode "${value}"; using "prefer".`);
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
