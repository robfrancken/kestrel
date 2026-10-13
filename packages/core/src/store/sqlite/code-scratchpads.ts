import type { CodeScratchpad } from '@suite/contracts';

import { notFound } from '../errors';
import { definedOnly } from '../patch';
import type { AppStore } from '../types';
import type { RepoContext } from './context';

// Run-code design §4: personal scratchpads. project_id is a foreign key (ON DELETE SET NULL); environment_key isn't,
// so a row whose Project is gone reports no environment either.

interface Row {
  id: string;
  name: string;
  code: string;
  project_id: string | null;
  environment_key: string | null;
  created_at: string;
  updated_at: string;
}

const toScratchpad = (row: Row): CodeScratchpad => ({
  id: row.id,
  name: row.name,
  code: row.code,
  projectId: row.project_id,
  environmentKey: row.project_id === null ? null : row.environment_key,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const COLUMNS = 'id, name, code, project_id, environment_key, created_at, updated_at';
const NEWEST_FIRST = 'ORDER BY updated_at DESC, id DESC';

export function createCodeScratchpadsRepo({
  db,
  open,
  now,
  newId,
}: RepoContext): AppStore['codeScratchpads'] {
  const global = db.prepare<[], Row>(
    `SELECT ${COLUMNS} FROM code_scratchpads WHERE project_id IS NULL ${NEWEST_FIRST}`,
  );
  const withProject = db.prepare<[string], Row>(
    `SELECT ${COLUMNS} FROM code_scratchpads WHERE project_id IS NULL OR project_id = ? ${NEWEST_FIRST}`,
  );
  const get = db.prepare<[string], Row>(`SELECT ${COLUMNS} FROM code_scratchpads WHERE id = ?`);
  const insert = db.prepare<[string, string, string, string | null, string | null, string, string]>(
    `INSERT INTO code_scratchpads (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const update = db.prepare<[string, string, string | null, string | null, string, string]>(
    'UPDATE code_scratchpads SET name = ?, code = ?, project_id = ?, environment_key = ?, updated_at = ? WHERE id = ?',
  );
  const remove = db.prepare<[string]>('DELETE FROM code_scratchpads WHERE id = ?');

  const read = (id: string): CodeScratchpad | null => {
    const row = get.get(id);
    return row ? toScratchpad(row) : null;
  };

  return {
    list({ projectId }) {
      open();
      return (projectId === undefined ? global.all() : withProject.all(projectId)).map(toScratchpad);
    },
    get(id) {
      open();
      return read(id);
    },
    insert(draft) {
      open();
      const id = newId();
      const at = now();
      insert.run(id, draft.name, draft.code, draft.projectId, draft.environmentKey, at, at);
      return read(id) as CodeScratchpad;
    },
    update(id, patch) {
      open();
      const current = read(id);
      if (!current) throw notFound('Scratchpad', id);
      const next = { ...current, ...definedOnly(patch) };
      update.run(next.name, next.code, next.projectId, next.environmentKey, now(), id);
      return read(id) as CodeScratchpad;
    },
    remove(id) {
      open();
      remove.run(id);
    },
  };
}
