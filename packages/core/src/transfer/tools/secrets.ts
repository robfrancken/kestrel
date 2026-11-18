import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { brand } from '@suite/brand';

import type { CoreServices } from '#core/services';
import { cutUtf8 } from '#core/util/utf8';

// Passwords for the tools (spec 01 §4.9, WP 2.5 acceptance criterion 9): never on a command line. Postgres tools get
// PGPASSWORD in their environment; MySQL and MariaDB tools a temporary 0600 option file named by
// --defaults-extra-file, deleted when the tool is done.

export type ToolEndpoint = Awaited<ReturnType<CoreServices['connections']['toolEndpoint']>>;

/**
 * The application name a job's tool connects with (WP 5.10, review of #198): the server activity list knows the
 * session as one of the app's own while the job runs. Cut to Postgres's 63 bytes, as the server would cut it.
 */
export const jobApplicationName = (jobId: string): string => cutUtf8(`${brand.name} job ${jobId}`, 63);

/**
 * libpq environment variables: the password, the TLS settings, and the job's application name. Through a tunnel,
 * PGHOSTADDR is its local end, so `--host` can name the server for TLS (pgConnectionArgs).
 */
export function pgEnvironment(endpoint: ToolEndpoint, jobId: string): Record<string, string> {
  const env: Record<string, string> = {};
  if (endpoint.password !== null) env['PGPASSWORD'] = endpoint.password;
  if (endpoint.tlsHost && endpoint.socketPath === null) env['PGHOSTADDR'] = endpoint.host;
  env['PGSSLMODE'] = endpoint.ssl.mode;
  if (endpoint.ssl.caFile) env['PGSSLROOTCERT'] = endpoint.ssl.caFile;
  if (endpoint.ssl.certFile) env['PGSSLCERT'] = endpoint.ssl.certFile;
  if (endpoint.ssl.keyFile) env['PGSSLKEY'] = endpoint.ssl.keyFile;
  env['PGAPPNAME'] = jobApplicationName(jobId);
  return env;
}

/** A double-quoted option-file value (MySQL option files unescape \\ and \"). */
const quoted = (value: string): string =>
  `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;

const MYSQL_SSL_MODES = {
  disable: 'DISABLED',
  prefer: 'PREFERRED',
  require: 'REQUIRED',
  'verify-ca': 'VERIFY_CA',
  'verify-full': 'VERIFY_IDENTITY',
} as const;

/** The `[client]` section for `endpoint`. MariaDB clients have no ssl-mode, so they get their own TLS switches. */
export function mysqlOptionFileText(endpoint: ToolEndpoint, client: 'mysql' | 'mariadb'): string {
  const lines = ['[client]'];
  if (endpoint.user !== null) lines.push(`user=${quoted(endpoint.user)}`);
  if (endpoint.password !== null) lines.push(`password=${quoted(endpoint.password)}`);
  if (endpoint.socketPath) lines.push(`socket=${quoted(endpoint.socketPath)}`);
  else {
    lines.push(`host=${quoted(endpoint.host)}`);
    if (endpoint.port !== null) lines.push(`port=${endpoint.port}`);
    lines.push('protocol=TCP');
  }
  const { ssl } = endpoint;
  if (client === 'mysql') {
    if (ssl.mode !== 'prefer') lines.push(`ssl-mode=${MYSQL_SSL_MODES[ssl.mode]}`);
  } else if (ssl.mode === 'disable') lines.push('skip-ssl');
  else if (ssl.mode !== 'prefer') {
    lines.push('ssl');
    if (ssl.mode === 'verify-ca' || ssl.mode === 'verify-full') lines.push('ssl-verify-server-cert');
  }
  if (ssl.mode !== 'disable') {
    if (ssl.caFile) lines.push(`ssl-ca=${quoted(ssl.caFile)}`);
    if (ssl.certFile) lines.push(`ssl-cert=${quoted(ssl.certFile)}`);
    if (ssl.keyFile) lines.push(`ssl-key=${quoted(ssl.keyFile)}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Writes the option file in a private folder under `tempDir` (mode 0700, file 0600), runs `use`, then deletes both. */
export async function withMysqlOptionFile<T>(
  tempDir: string,
  endpoint: ToolEndpoint,
  client: 'mysql' | 'mariadb',
  use: (file: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(path.join(tempDir, 'tool-'));
  try {
    const file = path.join(dir, 'client.cnf');
    await writeFile(file, mysqlOptionFileText(endpoint, client), { mode: 0o600, flag: 'wx' });
    return await use(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** `text` with every secret replaced by ***. */
export function scrub(text: string, secrets: readonly (string | null | undefined)[]): string {
  let out = text;
  for (const secret of secrets) if (secret) out = out.split(secret).join('***');
  return out;
}
