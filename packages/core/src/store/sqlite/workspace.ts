import type { Draft, WorkspaceState } from '@suite/contracts';

import type { AppStore } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

/** One row per window; the whole per-applet WorkspaceState is kept as JSON, unknown applets included (02 §2.10). */
export function createWorkspaceRepo({ db, open }: RepoContext): AppStore['workspace'] {
  const load = db.prepare<[string], { data: string }>('SELECT data FROM workspaces WHERE window_id = ?');
  const save = db.prepare<[string, string]>(
    'INSERT INTO workspaces (window_id, data) VALUES (?, ?) ON CONFLICT (window_id) DO UPDATE SET data = excluded.data',
  );
  const list = db.prepare<[], { window_id: string }>('SELECT window_id FROM workspaces ORDER BY window_id');
  const remove = db.prepare<[string]>('DELETE FROM workspaces WHERE window_id = ?');
  return {
    load(windowId) {
      open();
      const row = load.get(windowId);
      return row ? fromJson<WorkspaceState>(row.data) : null;
    },
    save(state) {
      open();
      save.run(state.windowId, toJson(state));
    },
    listWindows() {
      open();
      return list.all().map((row) => row.window_id);
    },
    deleteWindow(windowId) {
      open();
      remove.run(windowId);
    },
  };
}

export function createDraftsRepo({ db, open }: RepoContext): AppStore['drafts'] {
  const get = db.prepare<[string], { data: string }>('SELECT data FROM drafts WHERE tab_id = ?');
  const save = db.prepare<[string, string]>(
    'INSERT INTO drafts (tab_id, data) VALUES (?, ?) ON CONFLICT (tab_id) DO UPDATE SET data = excluded.data',
  );
  const remove = db.prepare<[string]>('DELETE FROM drafts WHERE tab_id = ?');
  return {
    get(tabId) {
      open();
      const row = get.get(tabId);
      return row ? fromJson<Draft>(row.data) : null;
    },
    save(draft) {
      open();
      save.run(draft.tabId, toJson(draft));
    },
    delete(tabId) {
      open();
      remove.run(tabId);
    },
  };
}
