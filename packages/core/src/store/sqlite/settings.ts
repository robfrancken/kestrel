import { SETTING_KEYS, SettingsSchema, suiteError, parseSettingValue, type Settings } from '@suite/contracts';

import type { AppStore } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

const known = new Set<string>(SETTING_KEYS);

/**
 * Settings (spec 02 §11): one row per key the user changed, validated against the contracts' schema. Keys never set
 * (including keys a later version added) take their defaults; stored values the schema no longer accepts are ignored.
 */
export function createSettingsRepo({ db, open }: RepoContext): AppStore['settings'] {
  const all = db.prepare<[], { key: string; value: string }>('SELECT key, value FROM settings');
  const upsert = db.prepare<[string, string]>(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
  );
  const remove = db.prepare<[string]>('DELETE FROM settings WHERE key = ?');
  const removeAll = db.prepare('DELETE FROM settings');
  let cached: Settings | null = null;

  const load = (): Settings => {
    const stored: Record<string, unknown> = {};
    for (const { key, value } of all.all()) {
      if (!known.has(key)) continue;
      const parsed = SettingsSchema.shape[key as keyof Settings].safeParse(fromJson<unknown>(value));
      if (parsed.success) stored[key] = parsed.data;
    }
    return SettingsSchema.parse(stored);
  };
  const current = (): Settings => structuredClone((cached ??= load()));
  const resetKeys = db.transaction((keys: readonly string[]) => {
    for (const key of keys) remove.run(key);
  });

  return {
    get() {
      open();
      return current();
    },
    set(key, value) {
      open();
      if (!known.has(key)) throw suiteError('INVALID_INPUT', `Unknown setting ${String(key)}`);
      const parsed = parseSettingValue(key, value);
      upsert.run(key, toJson(parsed));
      cached = null;
      return current();
    },
    reset(keys) {
      open();
      if (keys === undefined) removeAll.run();
      else resetKeys(keys);
      cached = null;
      return current();
    },
  };
}
