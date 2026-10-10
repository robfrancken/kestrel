import path from 'node:path';

import { ftError, type ConnectionDraft, type EngineId, type SslConfig } from '@suite/contracts';

import { CandidateList, emptyDraft, flag, hop, isRecord, port, readSourceFile, text } from './common';
import { appDataDir, xdgDataDir } from './paths';
import type { ImportEnvironment, Importer, ImportResult } from './types';

// DBeaver. Written against DBeaver Community 24.x and 25.x (workspace6 layout, used since 6.1.3).
// To be confirmed against real exported data at checkpoint C2.
//
// DBeaverData/workspace6/General/.dbeaver/data-sources.json:
//   folders: { "<path>": { parent?: "<path>" } }          a folder's key is its full path, e.g. "Prod/EU"
//   connections: { "<id>": {
//     provider ('postgresql' | 'mysql' | 'generic' | 'oracle' | …), driver ('postgres-jdbc' | 'mysql8' | 'mariaDB' |
//     'sqlite_jdbc' | …), name, folder, save-password,
//     configuration: { host, port (string), database, url, user (only when credentials aren't saved securely),
//       type ('dev' | 'test' | 'prod' | custom), bootstrap: {…},
//       handlers: { ssh_tunnel: { enabled, properties: { host, port, authType ('PASSWORD' | 'PUBLIC_KEY' | 'AGENT'),
//         keyPath, user? } }, postgre_ssl | mysql_ssl: { enabled, properties: { sslMode, ssl.ca.cert,
//         ssl.client.cert, ssl.client.key, ssl.require, ssl.verify.server } } } } } }
// User names and passwords live in credentials-config.json next to it (see secrets below).

const SOURCE = 'dbeaver';
const LABEL = 'DBeaver';

const ENVIRONMENTS = { dev: 'development', test: 'testing', prod: 'production' } as const;

const PG_SSL_MODES: Record<string, SslConfig['mode']> = {
  disable: 'disable',
  allow: 'prefer',
  prefer: 'prefer',
  require: 'require',
  'verify-ca': 'verify-ca',
  'verify-full': 'verify-full',
};

function engineOf(provider: string, driver: string): EngineId {
  const p = provider.toLowerCase();
  const d = driver.toLowerCase();
  if (p === 'postgresql') return 'postgres';
  if (p === 'mariadb' || (p === 'mysql' && d.includes('maria'))) return 'mariadb';
  if (p === 'mysql') return 'mysql';
  if (d.includes('sqlite')) return 'sqlite';
  return p === 'generic' ? d : p;
}

/** host, port and database from a JDBC URL, for connections configured by URL. */
function fromUrl(url: string | null): { host: string | null; port: number | null; database: string | null } {
  const match = /^jdbc:[a-z0-9]+:\/\/([^/:?;]+)(?::(\d+))?(?:\/([^?;]*))?/i.exec(url ?? '');
  return { host: match?.[1] ?? null, port: port(match?.[2]), database: text(match?.[3]) };
}

function ssl(handlers: Record<string, unknown>, warnings: string[]): SslConfig | null {
  const entry = Object.entries(handlers).find(
    ([id, h]) => id.endsWith('_ssl') && isRecord(h) && flag(h['enabled']),
  );
  if (!entry) return null;
  const props = isRecord(entry[1]) && isRecord(entry[1]['properties']) ? entry[1]['properties'] : {};
  const sslMode = text(props['sslMode'])?.toLowerCase();
  let mode: SslConfig['mode'];
  if (sslMode !== undefined) {
    mode = PG_SSL_MODES[sslMode] ?? 'prefer';
    if (PG_SSL_MODES[sslMode] === undefined)
      warnings.push(`Unknown SSL mode "${sslMode}"; TLS is set to "prefer".`);
  } else if (flag(props['ssl.verify.server'])) mode = 'verify-full';
  else mode = flag(props['ssl.require']) ? 'require' : 'prefer';
  return {
    mode,
    caFile: text(props['ssl.ca.cert'] ?? props['sslRootCert']),
    certFile: text(props['ssl.client.cert'] ?? props['sslCert']),
    keyFile: text(props['ssl.client.key'] ?? props['sslKey']),
  };
}

const SSH_AUTH = { PASSWORD: 'password', PUBLIC_KEY: 'key', AGENT: 'agent' } as const;

function ssh(handlers: Record<string, unknown>, warnings: string[]): ConnectionDraft['ssh'] {
  for (const [id, handler] of Object.entries(handlers)) {
    if (!isRecord(handler) || !flag(handler['enabled']) || id === 'ssh_tunnel') continue;
    if (handler['type'] === 'TUNNEL' || handler['type'] === 'PROXY')
      warnings.push(`The "${id}" network handler is not imported.`);
  }
  const tunnel = handlers['ssh_tunnel'];
  if (!isRecord(tunnel) || !flag(tunnel['enabled'])) return null;
  const props = isRecord(tunnel['properties']) ? tunnel['properties'] : {};
  if (Object.keys(props).some((key) => key.toLowerCase().startsWith('jump')))
    warnings.push('DBeaver jump servers are not imported; add the extra SSH hops after importing.');
  const authType = text(props['authType'])?.toUpperCase() ?? '';
  const auth = authType in SSH_AUTH ? SSH_AUTH[authType as keyof typeof SSH_AUTH] : 'auto';
  return {
    hops: [
      hop({
        host: text(props['host']),
        port: port(props['port']),
        user: text(props['user'] ?? props['userName']),
        auth,
        keyFile: auth === 'key' ? text(props['keyPath']) : null,
      }),
    ],
  };
}

function mapConnection(id: string, connection: Record<string, unknown>, warnings: string[]): ConnectionDraft {
  const provider = text(connection['provider']) ?? 'unknown';
  const engine = engineOf(provider, text(connection['driver']) ?? '');
  const config = isRecord(connection['configuration']) ? connection['configuration'] : {};
  const draft = emptyDraft(text(connection['name']) ?? id, engine);

  const type = text(config['type']);
  if (type !== null) {
    const env = (ENVIRONMENTS as Record<string, ConnectionDraft['environment']>)[type];
    if (env === undefined) warnings.push(`Connection type "${type}" was imported as development.`);
    draft.environment = env ?? 'development';
  }
  const bootstrap = config['bootstrap'];
  if (isRecord(bootstrap) && Object.keys(bootstrap).length > 0)
    warnings.push(`Bootstrap settings (${Object.keys(bootstrap).join(', ')}) are not imported.`);

  if (engine === 'sqlite') {
    draft.file = text(config['database']) ?? text(text(config['url'])?.replace(/^jdbc:sqlite:/i, ''));
    return draft;
  }
  const url = fromUrl(text(config['url']));
  draft.host = text(config['host']) ?? url.host;
  draft.port = port(config['port']) ?? url.port;
  draft.database = text(config['database']) ?? url.database;
  draft.user = text(config['user']);
  const handlers = isRecord(config['handlers']) ? config['handlers'] : {};
  draft.ssl = ssl(handlers, warnings) ?? draft.ssl;
  draft.ssh = ssh(handlers, warnings);
  return draft;
}

const MISSING_USER =
  'DBeaver keeps user names with its saved passwords. Import saved passwords to bring them over, or enter the user name after importing.';

export const dbeaver: Importer = {
  source: SOURCE,
  label: LABEL,

  defaultPath(env: ImportEnvironment): string | null {
    const base =
      env.platform === 'darwin'
        ? path.join(env.home, 'Library')
        : env.platform === 'win32'
          ? appDataDir(env)
          : xdgDataDir(env);
    return path.join(base, 'DBeaverData', 'workspace6', 'General', '.dbeaver', 'data-sources.json');
  },

  async read(file: string): Promise<ImportResult> {
    const data = await readSourceFile(file);
    let parsed: unknown;
    try {
      parsed = JSON.parse(data.toString('utf8')) as unknown;
    } catch (error) {
      throw ftError('INVALID_INPUT', `${path.basename(file)} could not be read`, {
        detail: (error as Error).message,
      });
    }
    if (!isRecord(parsed) || !isRecord(parsed['connections']))
      throw ftError('INVALID_INPUT', `${path.basename(file)} is not a DBeaver data-sources.json`);

    const list = new CandidateList();
    for (const [id, connection] of Object.entries(parsed['connections'])) {
      if (!isRecord(connection)) continue;
      const warnings: string[] = [];
      const draft = mapConnection(id, connection, warnings);
      const sshUserMissing = draft.ssh?.hops.some((h) => h.user === null) ?? false;
      if (draft.engine !== 'sqlite' && (draft.user === null || sshUserMissing)) warnings.push(MISSING_USER);
      const folder = text(connection['folder']);
      list.add({
        source: SOURCE,
        folders: folder === null ? [] : folder.split('/').filter(Boolean),
        id,
        draft,
        warnings,
        engineLabel: text(connection['provider']) ?? undefined,
      });
    }
    return list;
  },
};
