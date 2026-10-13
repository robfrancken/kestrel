import { folderTaken, notFound } from '../errors';
import type { AppStore, ProjectRecord, ProjectRecordData } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// Suite integration design §3.1. root_path is UNIQUE; the repo checks it first so both stores fail the same way.

interface Row {
  id: string;
  root_path: string;
  data: string;
  created_at: string;
}

const toRecord = (row: Row): ProjectRecord => ({
  id: row.id,
  rootPath: row.root_path,
  createdAt: row.created_at,
  data: fromJson<ProjectRecordData>(row.data),
});

const byName = (a: ProjectRecord, b: ProjectRecord): number => a.data.name.localeCompare(b.data.name);

export function createProjectsRepo({ db, open, now, newId }: RepoContext): AppStore['projects'] {
  const all = db.prepare<[], Row>('SELECT * FROM projects');
  const get = db.prepare<[string], Row>('SELECT * FROM projects WHERE id = ?');
  const byRoot = db.prepare<[string], Row>('SELECT * FROM projects WHERE root_path = ?');
  const insert = db.prepare<[string, string, string, string]>(
    'INSERT INTO projects (id, root_path, data, created_at) VALUES (?, ?, ?, ?)',
  );
  const update = db.prepare<[string, string, string]>(
    'UPDATE projects SET root_path = ?, data = ? WHERE id = ?',
  );
  const remove = db.prepare<[string]>('DELETE FROM projects WHERE id = ?');

  const insertProject = db.transaction((record: Omit<ProjectRecord, 'id' | 'createdAt'>): ProjectRecord => {
    if (byRoot.get(record.rootPath)) throw folderTaken(record.rootPath);
    const id = newId();
    insert.run(id, record.rootPath, toJson(record.data), now());
    return toRecord(get.get(id) as Row);
  });
  const updateProject = db.transaction(
    (id: string, patch: Partial<ProjectRecordData> & { rootPath?: string }): ProjectRecord => {
      const row = get.get(id);
      if (!row) throw notFound('Project', id);
      const { rootPath = row.root_path, ...data } = patch;
      const owner = byRoot.get(rootPath);
      if (owner && owner.id !== id) throw folderTaken(rootPath);
      update.run(rootPath, toJson({ ...fromJson<ProjectRecordData>(row.data), ...data }), id);
      return toRecord(get.get(id) as Row);
    },
  );

  return {
    list() {
      open();
      return all.all().map(toRecord).sort(byName);
    },
    get(id) {
      open();
      const row = get.get(id);
      return row ? toRecord(row) : null;
    },
    byRoot(rootPath) {
      open();
      const row = byRoot.get(rootPath);
      return row ? toRecord(row) : null;
    },
    insert(record) {
      open();
      return insertProject(record);
    },
    update(id, patch) {
      open();
      return updateProject(id, patch);
    },
    remove(id) {
      open();
      remove.run(id);
    },
  };
}
