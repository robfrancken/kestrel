import type { SiteBranch } from '@suite/contracts';

import { notFound } from '../errors';
import { definedOnly } from '../patch';
import type { AppStore, SiteProcessRow, SiteRecord } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// Local sites design §4.4: site records, and the processes the core runs (§5.3). project_id is a foreign key (ON
// DELETE SET NULL); environment_key isn't, so a row whose Project is gone reports no environment either.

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
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const COLUMNS =
  'id, name, slug, root_path, project_id, environment_key, php_setting, processes, branch, created_at, updated_at';

export function createSitesRepo({ db, open, now, newId }: RepoContext): AppStore['sites'] {
  const list = db.prepare<[], SiteRow>(`SELECT ${COLUMNS} FROM sites ORDER BY name, id`);
  const get = db.prepare<[string], SiteRow>(`SELECT ${COLUMNS} FROM sites WHERE id = ?`);
  const insert = db.prepare(`INSERT INTO sites (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update = db.prepare(
    `UPDATE sites SET name = ?, slug = ?, environment_key = ?, php_setting = ?, processes = ?, branch = ?,
       updated_at = ?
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
