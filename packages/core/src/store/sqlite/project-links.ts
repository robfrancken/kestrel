import type { ProjectLinkRef } from '@suite/contracts';

import type { AppStore } from '../types';
import type { RepoContext } from './context';

// Suite integration design §3.4: one table of links for every applet. Rows cascade with their Project.

interface Row {
  project_id: string;
  environment_key: string;
  applet: string;
  kind: string;
  target_id: string;
}

const toRef = (row: Row): ProjectLinkRef => ({
  projectId: row.project_id,
  environmentKey: row.environment_key,
  applet: row.applet,
  kind: row.kind,
  targetId: row.target_id,
});

const COLUMNS = 'project_id, environment_key, applet, kind, target_id';
const KEY = 'project_id = ? AND environment_key = ? AND applet = ? AND kind = ? AND target_id = ?';
const ORDER = 'ORDER BY created_at, rowid';

const keyOf = (ref: ProjectLinkRef): [string, string, string, string, string] => [
  ref.projectId,
  ref.environmentKey,
  ref.applet,
  ref.kind,
  ref.targetId,
];

export function createProjectLinksRepo({ db, open, now }: RepoContext): AppStore['projectLinks'] {
  const forProject = db.prepare<[string], Row>(
    `SELECT ${COLUMNS} FROM project_links WHERE project_id = ? ${ORDER}`,
  );
  const forEnvironment = db.prepare<[string, string], Row>(
    `SELECT ${COLUMNS} FROM project_links WHERE project_id = ? AND environment_key = ? ${ORDER}`,
  );
  const forTarget = db.prepare<[string, string, string], Row>(
    `SELECT ${COLUMNS} FROM project_links WHERE applet = ? AND kind = ? AND target_id = ? ${ORDER}`,
  );
  const targets = db.prepare<[string, string], { target_id: string }>(
    'SELECT DISTINCT target_id FROM project_links WHERE applet = ? AND kind = ?',
  );
  const add = db.prepare<[string, string, string, string, string, string]>(
    `INSERT INTO project_links (${COLUMNS}, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
  );
  const remove = db.prepare<[string, string, string, string, string]>(
    `DELETE FROM project_links WHERE ${KEY}`,
  );
  const removeTarget = db.prepare<[string, string, string], { project_id: string }>(
    'DELETE FROM project_links WHERE applet = ? AND kind = ? AND target_id = ? RETURNING project_id',
  );
  const removeEnvironment = db.prepare<[string, string]>(
    'DELETE FROM project_links WHERE project_id = ? AND environment_key = ?',
  );

  return {
    forProject(projectId, environmentKey) {
      open();
      const rows =
        environmentKey === undefined
          ? forProject.all(projectId)
          : forEnvironment.all(projectId, environmentKey);
      return rows.map(toRef);
    },
    forTarget(applet, kind, targetId) {
      open();
      return forTarget.all(applet, kind, targetId).map(toRef);
    },
    targets(applet, kind) {
      open();
      return targets.all(applet, kind).map((row) => row.target_id);
    },
    add(ref) {
      open();
      add.run(...keyOf(ref), now());
    },
    remove(ref) {
      open();
      remove.run(...keyOf(ref));
    },
    removeTarget(applet, kind, targetId) {
      open();
      return [...new Set(removeTarget.all(applet, kind, targetId).map((row) => row.project_id))];
    },
    removeEnvironment(projectId, environmentKey) {
      open();
      removeEnvironment.run(projectId, environmentKey);
    },
  };
}
