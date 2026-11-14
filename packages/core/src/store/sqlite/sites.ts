import type { SiteBranch } from '@suite/contracts';

import { notFound } from '../errors';
import { definedOnly } from '../patch';
import type {
  AppStore,
  LocalS3KeysRow,
  NativeServiceRow,
  SiteProcessRow,
  SiteImageRecord,
  SiteRecord,
  SiteShareRow,
  SystemChangeRow,
} from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// Local sites design §4.4: site records, and the processes the core runs (§5.3). project_id is a foreign key (ON
// DELETE SET NULL); environment_key isn't, so a row whose Project is gone reports no environment either. Sites Phase 3
// (migration 019): the local CA, the applied system changes, native services, shares and tunnel tokens; secrets only
// as ciphertext. B8 (migration 037): the S3 service's key pair.

interface SiteRow {
  id: string;
  name: string;
  slug: string;
  root_path: string;
  project_id: string | null;
  environment_key: string | null;
  php_setting: string;
  processes: string;
  branch: string | null;
  image: string | null;
  created_at: string;
  updated_at: string;
}

const toSite = (row: SiteRow): SiteRecord => ({
  id: row.id,
  name: row.name,
  slug: row.slug,
  rootPath: row.root_path,
  projectId: row.project_id,
  environmentKey: row.project_id === null ? null : row.environment_key,
  phpSetting: row.php_setting,
  processes: fromJson<SiteRecord['processes']>(row.processes),
  branch: row.branch === null ? null : fromJson<SiteBranch>(row.branch),
  // Only an image site has one, as in the memory store.
  ...(row.image === null ? {} : { image: fromJson<SiteImageRecord>(row.image) }),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const COLUMNS =
  'id, name, slug, root_path, project_id, environment_key, php_setting, processes, branch, image, created_at, updated_at';

export function createSitesRepo({ db, open, now, newId }: RepoContext): AppStore['sites'] {
  const list = db.prepare<[], SiteRow>(`SELECT ${COLUMNS} FROM sites ORDER BY name, id`);
  const get = db.prepare<[string], SiteRow>(`SELECT ${COLUMNS} FROM sites WHERE id = ?`);
  const insert = db.prepare(`INSERT INTO sites (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update = db.prepare(
    `UPDATE sites SET name = ?, slug = ?, environment_key = ?, php_setting = ?, processes = ?, branch = ?,
       image = ?, updated_at = ?
     WHERE id = ?`,
  );
  const remove = db.prepare<[string]>('DELETE FROM sites WHERE id = ?');

  const read = (id: string): SiteRecord | null => {
    const row = get.get(id);
    return row ? toSite(row) : null;
  };

  return {
    list() {
      open();
      return list.all().map(toSite);
    },
    get(id) {
      open();
      return read(id);
    },
    insert(draft) {
      open();
      const id = newId();
      const at = now();
      insert.run(
        id,
        draft.name,
        draft.slug,
        draft.rootPath,
        draft.projectId,
        draft.environmentKey,
        draft.phpSetting,
        toJson(draft.processes),
        draft.branch === null ? null : toJson(draft.branch),
        draft.image ? toJson(draft.image) : null,
        at,
        at,
      );
      return read(id) as SiteRecord;
    },
    update(id, patch) {
      open();
      const current = read(id);
      if (!current) throw notFound('Site', id);
      const next = { ...current, ...definedOnly(patch) };
      update.run(
        next.name,
        next.slug,
        next.environmentKey,
        next.phpSetting,
        toJson(next.processes),
        next.branch === null ? null : toJson(next.branch),
        next.image ? toJson(next.image) : null,
        now(),
        id,
      );
      return read(id) as SiteRecord;
    },
    remove(id) {
      open();
      remove.run(id);
    },
  };
}

interface ProcessRow {
  site_id: string;
  process_key: string;
  pid: number;
  started_at: string;
  program: string;
  port: number | null;
  log_path: string;
  stop_requested: number;
}

const toProcess = (row: ProcessRow): SiteProcessRow => ({
  siteId: row.site_id,
  processKey: row.process_key,
  pid: row.pid,
  startedAt: row.started_at,
  program: row.program,
  port: row.port,
  logPath: row.log_path,
  stopRequested: row.stop_requested === 1,
});

export function createSiteProcessesRepo({ db, open }: RepoContext): AppStore['siteProcesses'] {
  const list = db.prepare<[], ProcessRow>(
    `SELECT site_id, process_key, pid, started_at, program, port, log_path, stop_requested FROM site_processes
     ORDER BY site_id, process_key`,
  );
  const put = db.prepare(
    `INSERT OR REPLACE INTO site_processes
       (site_id, process_key, pid, started_at, program, port, log_path, stop_requested)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const remove = db.prepare<[string, string]>(
    'DELETE FROM site_processes WHERE site_id = ? AND process_key = ?',
  );
  const stopAll = db.prepare('UPDATE site_processes SET stop_requested = 1');

  return {
    list() {
      open();
      return list.all().map(toProcess);
    },
    put(row) {
      open();
      put.run(
        row.siteId,
        row.processKey,
        row.pid,
        row.startedAt,
        row.program,
        row.port,
        row.logPath,
        row.stopRequested ? 1 : 0,
      );
    },
    remove(siteId, processKey) {
      open();
      remove.run(siteId, processKey);
    },
    requestStopAll() {
      open();
      stopAll.run();
    },
  };
}

interface CaRow {
  root_pem: string;
  intermediate_pem: string;
  key_ciphertext: string;
  key_backend: string;
  fingerprint: string;
  created_at: string;
}

export function createSiteCaRepo({ db, open }: RepoContext): AppStore['siteCa'] {
  const get = db.prepare<[], CaRow>(
    `SELECT root_pem, intermediate_pem, key_ciphertext, key_backend, fingerprint, created_at FROM sites_ca
     WHERE id = 1`,
  );
  const put = db.prepare(
    `INSERT OR REPLACE INTO sites_ca
       (id, root_pem, intermediate_pem, key_ciphertext, key_backend, fingerprint, created_at)
     VALUES (1, ?, ?, ?, ?, ?, ?)`,
  );
  const remove = db.prepare('DELETE FROM sites_ca');
  return {
    get() {
      open();
      const row = get.get();
      return row
        ? {
            rootPem: row.root_pem,
            intermediatePem: row.intermediate_pem,
            intermediateKey: { ciphertext: row.key_ciphertext, backend: row.key_backend },
            fingerprint: row.fingerprint,
            createdAt: row.created_at,
          }
        : null;
    },
    set(row) {
      open();
      put.run(
        row.rootPem,
        row.intermediatePem,
        row.intermediateKey.ciphertext,
        row.intermediateKey.backend,
        row.fingerprint,
        row.createdAt,
      );
    },
    remove() {
      open();
      remove.run();
    },
  };
}

interface ChangeRow {
  kind: string;
  mechanism: string;
  steps: string;
  details: string;
  applied_at: string;
}

const toChange = (row: ChangeRow): SystemChangeRow => ({
  kind: row.kind as SystemChangeRow['kind'],
  mechanism: row.mechanism as SystemChangeRow['mechanism'],
  steps: fromJson<SystemChangeRow['steps']>(row.steps),
  details: fromJson<SystemChangeRow['details']>(row.details),
  appliedAt: row.applied_at,
});

export function createSiteSystemChangesRepo({ db, open }: RepoContext): AppStore['siteSystemChanges'] {
  const columns = 'kind, mechanism, steps, details, applied_at';
  const list = db.prepare<[], ChangeRow>(`SELECT ${columns} FROM sites_system_changes ORDER BY kind`);
  const get = db.prepare<[string], ChangeRow>(`SELECT ${columns} FROM sites_system_changes WHERE kind = ?`);
  const put = db.prepare(`INSERT OR REPLACE INTO sites_system_changes (${columns}) VALUES (?, ?, ?, ?, ?)`);
  const remove = db.prepare<[string]>('DELETE FROM sites_system_changes WHERE kind = ?');
  return {
    list() {
      open();
      return list.all().map(toChange);
    },
    get(kind) {
      open();
      const row = get.get(kind);
      return row ? toChange(row) : null;
    },
    put(row) {
      open();
      put.run(row.kind, row.mechanism, toJson(row.steps), toJson(row.details), row.appliedAt);
    },
    remove(kind) {
      open();
      remove.run(kind);
    },
  };
}

interface NativeRow {
  id: string;
  kind: string;
  line: string;
  version: string;
  port: number;
  ui_port: number | null;
  ui_target: number | null;
  pid: number | null;
  started_at: string | null;
  program: string | null;
  stop_requested: number;
  created_at: string;
}

const toNative = (row: NativeRow): NativeServiceRow => ({
  id: row.id,
  kind: row.kind as NativeServiceRow['kind'],
  line: row.line,
  version: row.version,
  port: row.port,
  uiPort: row.ui_port,
  uiTarget: row.ui_target,
  pid: row.pid,
  startedAt: row.started_at,
  program: row.program,
  stopRequested: row.stop_requested === 1,
  createdAt: row.created_at,
});

export function createNativeServicesRepo({ db, open }: RepoContext): AppStore['nativeServices'] {
  const columns =
    'id, kind, line, version, port, ui_port, ui_target, pid, started_at, program, stop_requested, created_at';
  const list = db.prepare<[], NativeRow>(`SELECT ${columns} FROM native_services ORDER BY id`);
  const put = db.prepare(
    `INSERT OR REPLACE INTO native_services (${columns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const remove = db.prepare<[string]>('DELETE FROM native_services WHERE id = ?');
  return {
    list() {
      open();
      return list.all().map(toNative);
    },
    put(row) {
      open();
      put.run(
        row.id,
        row.kind,
        row.line,
        row.version,
        row.port,
        row.uiPort,
        row.uiTarget,
        row.pid,
        row.startedAt,
        row.program,
        row.stopRequested ? 1 : 0,
        row.createdAt,
      );
    },
    remove(id) {
      open();
      remove.run(id);
    },
  };
}

interface ShareRow {
  id: string;
  site_id: string;
  kind: string;
  pid: number | null;
  started_at: string | null;
  program: string | null;
  expires_at: string;
}

const toShare = (row: ShareRow): SiteShareRow => ({
  id: row.id,
  siteId: row.site_id,
  kind: row.kind as SiteShareRow['kind'],
  pid: row.pid,
  startedAt: row.started_at,
  program: row.program,
  expiresAt: row.expires_at,
});

export function createSiteSharesRepo({ db, open }: RepoContext): AppStore['siteShares'] {
  const columns = 'id, site_id, kind, pid, started_at, program, expires_at';
  const list = db.prepare<[], ShareRow>(`SELECT ${columns} FROM site_shares ORDER BY id`);
  const put = db.prepare(`INSERT OR REPLACE INTO site_shares (${columns}) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const remove = db.prepare<[string]>('DELETE FROM site_shares WHERE id = ?');
  return {
    list() {
      open();
      return list.all().map(toShare);
    },
    put(row) {
      open();
      put.run(row.id, row.siteId, row.kind, row.pid, row.startedAt, row.program, row.expiresAt);
    },
    remove(id) {
      open();
      remove.run(id);
    },
  };
}

export function createLocalS3KeysRepo({ db, open, now }: RepoContext): AppStore['localS3Keys'] {
  const get = db.prepare<[], { access_key_id: string; ciphertext: string; backend: string }>(
    'SELECT access_key_id, ciphertext, backend FROM local_s3_keys WHERE id = 1',
  );
  const put = db.prepare<[string, string, string, string]>(
    `INSERT OR IGNORE INTO local_s3_keys (id, access_key_id, ciphertext, backend, created_at) VALUES (1, ?, ?, ?, ?)`,
  );
  const read = (): LocalS3KeysRow | null => {
    const row = get.get();
    return row
      ? { accessKeyId: row.access_key_id, secret: { ciphertext: row.ciphertext, backend: row.backend } }
      : null;
  };
  return {
    get() {
      open();
      return read();
    },
    create(row) {
      open();
      put.run(row.accessKeyId, row.secret.ciphertext, row.secret.backend, now());
      return read() ?? row;
    },
  };
}

export function createTunnelSecretsRepo({ db, open, now }: RepoContext): AppStore['tunnelSecrets'] {
  const get = db.prepare<[string], { ciphertext: string; backend: string }>(
    'SELECT ciphertext, backend FROM tunnel_secrets WHERE provider = ?',
  );
  const put = db.prepare<[string, string, string, string]>(
    `INSERT OR REPLACE INTO tunnel_secrets (provider, ciphertext, backend, updated_at) VALUES (?, ?, ?, ?)`,
  );
  const remove = db.prepare<[string]>('DELETE FROM tunnel_secrets WHERE provider = ?');
  return {
    get(provider) {
      open();
      const row = get.get(provider);
      return row ? { ciphertext: row.ciphertext, backend: row.backend } : null;
    },
    set(provider, value) {
      open();
      if (value === null) remove.run(provider);
      else put.run(provider, value.ciphertext, value.backend, now());
    },
  };
}
