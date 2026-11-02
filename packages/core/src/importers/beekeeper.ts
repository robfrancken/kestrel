import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  suiteError,
  type ConnectionDraft,
  type EngineId,
  type SecretKey,
  type SshHop,
} from '@suite/contracts';
import Database from 'better-sqlite3';

import { CandidateList, emptyDraft, flag, hop, port, text } from './common';
import { appDataDir } from './paths';
import { copySourceFile } from './source-file';
import type { ImportEnvironment, Importer, ImportResult } from './types';

// Beekeeper Studio. Written against Beekeeper Studio 4.x and 5.x. To be confirmed against real data at checkpoint C2.
//
// app.db (SQLite, opened read-only), table saved_connection (TypeORM entity SavedConnection):
//   id, name, connectionType ('postgresql' | 'mysql' | 'mariadb' | 'sqlite' | 'cockroachdb' | 'sqlserver' | …),
//   host, port, socketPath, socketPathEnabled, username, defaultDatabase, path (SQLite file), trustServerCertificate
//   (SQL Server, newer versions),
//   sshEnabled, sshHost, sshPort, sshMode ('agent' | 'keyfile' | 'userpass'), sshKeyfile, sshUsername,
//   sshBastionHost ('[user@]host[:port]', a jump host in front of sshHost),
//   ssl, sslCaFile, sslCertFile, sslKeyFile, sslRejectUnauthorized, labelColor, readOnlyMode,
//   connectionFolderId → connection_folder(id, name) in versions with folders.
//   password, sshPassword, sshKeyfilePassword: encrypted with a key generated per installation. That scheme is not a
//   documented interface, so passwords are never imported; they are set to 'ask'.
// The database is read from a temporary copy (with its WAL, which holds Beekeeper's latest writes): opening it in
// place, even read-only, makes SQLite create -shm/-wal files next to it, or fail where it can't.
// Columns an older version lacks read as missing.

const SOURCE = 'beekeeper';
const LABEL = 'Beekeeper Studio';

const ENGINES: Record<string, EngineId> = {
  postgresql: 'postgres',
  mysql: 'mysql',
  mariadb: 'mariadb',
  sqlite: 'sqlite',
  sqlserver: 'sqlserver',
};

const COLORS: Record<string, string> = {
  red: '#E5484D',
  orange: '#F76B15',
  yellow: '#FFC53D',
  green: '#30A46C',
  blue: '#0090FF',
  purple: '#8E4EC6',
  pink: '#D6409F',
};

type Row = Record<string, unknown>;

/** A bastion written as '[user@]host[:port]'. */
function bastion(value: string, fallbackUser: string | null): SshHop {
  const match = /^(?:([^@]+)@)?([^:]+)(?::(\d+))?$/.exec(value);
  return hop({ host: match?.[2] ?? value, port: port(match?.[3]), user: match?.[1] ?? fallbackUser });
}

function mapRow(row: Row, ask: SecretKey[], warnings: string[]): ConnectionDraft {
  const type = text(row['connectionType']) ?? 'unknown';
  const engine = ENGINES[type.toLowerCase()] ?? type.toLowerCase();
  const draft = emptyDraft(
    text(row['name']) ?? text(row['host']) ?? text(row['path']) ?? 'Connection',
    engine,
  );
  draft.color = COLORS[text(row['labelColor']) ?? ''] ?? null;
  if (flag(row['readOnlyMode'])) draft.safeMode = 'readOnly';
  if (engine === 'sqlite') {
    draft.file = text(row['path']);
    return draft;
  }
  draft.host = text(row['host']);
  draft.port = port(row['port']);
  draft.user = text(row['username']);
  draft.database = text(row['defaultDatabase']);
  if (flag(row['socketPathEnabled'])) draft.socketPath = text(row['socketPath']);
  draft.ssl = flag(row['ssl'])
    ? {
        mode:
          row['sslRejectUnauthorized'] === undefined || flag(row['sslRejectUnauthorized'])
            ? 'verify-full'
            : 'require',
        caFile: text(row['sslCaFile']),
        certFile: text(row['sslCertFile']),
        keyFile: text(row['sslKeyFile']),
      }
    : { ...draft.ssl, mode: 'disable' };
  // SQL Server's "Trust server certificate": encrypted, the certificate unchecked.
  if (engine === 'sqlserver' && flag(row['trustServerCertificate']))
    draft.ssl = { ...draft.ssl, mode: 'require' };

  if (flag(row['sshEnabled'])) {
    const user = text(row['sshUsername']);
    const mode = text(row['sshMode']);
    const auth =
      mode === 'agent' ? 'agent' : mode === 'keyfile' ? 'key' : mode === 'userpass' ? 'password' : 'auto';
    if (mode !== null && auth === 'auto')
      warnings.push(`Unknown SSH mode "${mode}"; SSH authentication is automatic.`);
    const jump = text(row['sshBastionHost']);
    const hops = jump === null ? [] : [bastion(jump, user)];
    hops.push(
      hop({
        host: text(row['sshHost']),
        port: port(row['sshPort']),
        user,
        auth,
        keyFile: auth === 'key' ? text(row['sshKeyfile']) : null,
      }),
    );
    if (auth === 'key' && text(row['sshKeyfilePassword']) !== null)
      ask.push(`sshPassphrase:${hops.length - 1}`);
    draft.ssh = { hops };
  }
  return draft;
}

/** Opens app.db read-only; INVALID_INPUT when it isn't a Beekeeper database. */
function open(file: string): Database.Database {
  let db: Database.Database;
  let found: unknown;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
    found = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'saved_connection'")
      .get();
  } catch (error) {
    throw suiteError('INVALID_INPUT', `${path.basename(file)} is not a Beekeeper Studio database`, {
      detail: (error as Error).message,
    });
  }
  if (found === undefined) {
    db.close();
    throw suiteError('INVALID_INPUT', `${path.basename(file)} has no Beekeeper Studio connections`);
  }
  return db;
}

export const beekeeper: Importer = {
  source: SOURCE,
  label: LABEL,
  readsSecrets: false,

  defaultPath(env: ImportEnvironment): string | null {
    return path.join(appDataDir(env), 'beekeeper-studio', 'app.db');
  },

  async read(file: string): Promise<ImportResult> {
    const dir = await mkdtemp(path.join(tmpdir(), 'suite-beekeeper-'));
    try {
      return readCopy(await copyDatabase(file, dir));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
};

/** app.db also keeps Beekeeper's query history, so it can be far larger than the other sources' files. */
const DATABASE_MAX_BYTES = 512 * 1024 * 1024;

/** Copies `file` and its WAL, if any, into `dir`. Fails as every source's read does (source-file.ts). */
async function copyDatabase(file: string, dir: string): Promise<string> {
  const copy = path.join(dir, path.basename(file));
  await copySourceFile(file, copy, DATABASE_MAX_BYTES);
  await copySourceFile(`${file}-wal`, `${copy}-wal`, DATABASE_MAX_BYTES).catch(() => undefined);
  return copy;
}

function readCopy(file: string): ImportResult {
  const db = open(file);
  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((t) => (t as { name: string }).name),
    );
    const folders = new Map<unknown, string>();
    if (tables.has('connection_folder'))
      for (const f of db.prepare('SELECT id, name FROM connection_folder').all() as Row[])
        if (text(f['name']) !== null) folders.set(f['id'], text(f['name']) ?? '');

    const list = new CandidateList();
    for (const row of db.prepare('SELECT * FROM saved_connection ORDER BY id').all() as Row[]) {
      const warnings: string[] = [];
      const ask: SecretKey[] = [];
      const draft = mapRow(row, ask, warnings);
      const folder = folders.get(row['connectionFolderId']);
      list.add({
        source: SOURCE,
        folders: folder === undefined ? [] : [folder],
        id: text(row['id']) ?? '',
        draft,
        warnings,
        ask,
        engineLabel: text(row['connectionType']) ?? undefined,
      });
    }
    return list;
  } catch (error) {
    throw suiteError('INVALID_INPUT', `${path.basename(file)} could not be read`, {
      detail: (error as Error).message,
    });
  } finally {
    db.close();
  }
}
