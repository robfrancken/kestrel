import path from 'node:path';

import { suiteError, type ConnectionDraft, type EngineId, type SslConfig } from '@suite/contracts';

import {
  CandidateList,
  emptyDraft,
  environment,
  flag,
  hexColor,
  hop,
  isRecord,
  parsePropertyList,
  port,
  text,
} from './common';
import { appDataDir } from './paths';
import { readSourceFile } from './source-file';
import type { ImportEnvironment, Importer, ImportResult } from './types';

// TablePlus. Written against TablePlus 6.x for macOS (the format has been stable since 3.x); the Windows build is
// assumed to keep the same keys in JSON. To be confirmed against real exported data at checkpoint C2.
//
// Data/Connections.plist: an array of dicts, one per connection.
//   ID, ConnectionName, Driver ('PostgreSQL' | 'MySQL' | 'MariaDB' | 'SQLite' | 'SQLServer' | 'Redis' | …),
//   DatabaseHost, DatabasePort (string), DatabaseUser, DatabaseName, DatabasePath (SQLite file),
//   DatabaseSocket, Enviroment (sic; 'local' | 'development' | 'testing' | 'staging' | 'production'),
//   statusColor ('#RRGGBB'), GroupID,
//   isOverSSH, ServerAddress, ServerPort, ServerUser, isUsePrivateKey, ServerPrivateKeyName (key path),
//   tLSMode (0 preferred, 1 disabled, 2 required, 3 verify CA, 4 verify full),
//   TLSKeyPaths ([client key, client certificate, CA certificate]).
// Data/ConnectionGroups.plist (next to it, optional): an array of { ID, Name }.
// Passwords live in the macOS keychain (DPAPI on Windows) and are never imported: they are set to 'ask'.

const ENGINES: Record<string, EngineId> = {
  postgresql: 'postgres',
  mysql: 'mysql',
  mariadb: 'mariadb',
  sqlite: 'sqlite',
  sqlserver: 'sqlserver',
};

const TLS_MODES: Record<number, SslConfig['mode']> = {
  0: 'prefer',
  1: 'disable',
  2: 'require',
  3: 'verify-ca',
  4: 'verify-full',
};

const SOURCE = 'tableplus';
const LABEL = 'TablePlus';

/** Group names by ID from the groups file next to `file`; empty when it is missing or unreadable. */
async function readGroups(file: string): Promise<Map<string, string>> {
  const groups = new Map<string, string>();
  const name = `ConnectionGroups${path.extname(file)}`;
  let parsed: unknown;
  try {
    parsed = parsePropertyList(await readSourceFile(path.join(path.dirname(file), name)), name);
  } catch {
    return groups;
  }
  if (!Array.isArray(parsed)) return groups;
  for (const entry of parsed) {
    const id = isRecord(entry) ? text(entry['ID']) : null;
    const groupName = isRecord(entry) ? text(entry['Name']) : null;
    if (id !== null && groupName !== null) groups.set(id, groupName);
  }
  return groups;
}

function mapEntry(entry: Record<string, unknown>, warnings: string[]): ConnectionDraft {
  const driver = text(entry['Driver']) ?? 'unknown';
  const engine = ENGINES[driver.toLowerCase()] ?? driver.toLowerCase();
  const draft = emptyDraft(
    text(entry['ConnectionName']) ?? text(entry['DatabaseHost']) ?? 'Connection',
    engine,
  );
  draft.color = hexColor(entry['statusColor']);
  draft.environment = environment(entry['Enviroment'] ?? entry['Environment']) ?? 'development';

  if (engine === 'sqlite') {
    draft.file = text(entry['DatabasePath']);
    return draft;
  }
  draft.host = text(entry['DatabaseHost']);
  draft.port = port(entry['DatabasePort']);
  draft.user = text(entry['DatabaseUser']);
  draft.database = text(entry['DatabaseName']);
  draft.socketPath = text(entry['DatabaseSocket']);

  const tlsMode = entry['tLSMode'] ?? entry['TlsMode'];
  if (tlsMode !== undefined) {
    const mode = typeof tlsMode === 'number' ? TLS_MODES[tlsMode] : undefined;
    if (mode === undefined)
      warnings.push(`Unknown TLS mode ${JSON.stringify(tlsMode)}; TLS is set to "prefer".`);
    const paths = Array.isArray(entry['TLSKeyPaths']) ? entry['TLSKeyPaths'].map(text) : [];
    draft.ssl = {
      mode: mode ?? 'prefer',
      keyFile: paths[0] ?? null,
      certFile: paths[1] ?? null,
      caFile: paths[2] ?? null,
    };
  }

  if (flag(entry['isOverSSH'])) {
    const usesKey = flag(entry['isUsePrivateKey']);
    draft.ssh = {
      hops: [
        hop({
          host: text(entry['ServerAddress']),
          port: port(entry['ServerPort']),
          user: text(entry['ServerUser']),
          auth: usesKey ? 'key' : 'password',
          keyFile: usesKey ? text(entry['ServerPrivateKeyName']) : null,
        }),
      ],
    };
  }
  return draft;
}

export const tableplus: Importer = {
  source: SOURCE,
  label: LABEL,
  readsSecrets: false,

  defaultPath(env: ImportEnvironment): string | null {
    if (env.platform === 'darwin')
      return path.join(appDataDir(env), 'com.tinyapp.TablePlus', 'Data', 'Connections.plist');
    if (env.platform === 'win32')
      return path.join(appDataDir(env), 'com.tinyapp.TablePlus', 'Data', 'Connections.json');
    return null;
  },

  async read(file: string): Promise<ImportResult> {
    const parsed = parsePropertyList(await readSourceFile(file), path.basename(file));
    if (!Array.isArray(parsed))
      throw suiteError('INVALID_INPUT', `${path.basename(file)} is not a TablePlus connection list`);
    const groups = await readGroups(file);
    const list = new CandidateList();
    parsed.forEach((entry, index) => {
      if (!isRecord(entry)) return;
      const warnings: string[] = [];
      const draft = mapEntry(entry, warnings);
      const group = groups.get(text(entry['GroupID']) ?? '');
      list.add({
        source: SOURCE,
        folders: group === undefined ? [] : [group],
        id: text(entry['ID']) ?? String(index),
        draft,
        warnings,
        engineLabel: text(entry['Driver']) ?? undefined,
      });
    });
    return list;
  },
};
