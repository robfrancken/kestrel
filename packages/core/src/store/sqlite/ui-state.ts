import type { AppStore } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

export function createUiStateRepo({ db, open }: RepoContext): AppStore['uiState'] {
  const get = db.prepare<[string], { value: string }>('SELECT value FROM ui_state WHERE key = ?');
  const set = db.prepare<[string, string]>(
    'INSERT INTO ui_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  );
  return {
    get(key) {
      open();
      const row = get.get(key);
      return row ? fromJson<unknown>(row.value) : null;
    },
    set(key, value) {
      open();
      set.run(key, toJson(value));
    },
  };
}
