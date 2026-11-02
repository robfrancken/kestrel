import { defaultSettings, parseSettingValue, SYNC_SETTING_KEYS, type SettingKey } from '@suite/contracts';

import { canonicalJson } from '#core/util/canonical';
import type { EntityAdapter } from './types';

// Settings (WP 5.20 plan §3.1): only SYNC_SETTING_KEYS, one file per key. A setting at its default has no file, and a
// file that goes away means the default (briefs/sync-plan.md change 4). NON_PORTABLE_SETTINGS and snippets.library
// never get one. PR 5's holds guard the keys whose change lowers protection.

const SYNCED = new Set<string>(SYNC_SETTING_KEYS);

const synced = (key: string): key is SettingKey => SYNCED.has(key);

export const settingsAdapter: EntityAdapter<unknown> = {
  kind: 'setting',
  list(ctx) {
    const settings = ctx.store.settings.get();
    const defaults = defaultSettings();
    return new Map(
      SYNC_SETTING_KEYS.filter((key) => canonicalJson(settings[key]) !== canonicalJson(defaults[key])).map(
        (key) => [key, settings[key]],
      ),
    );
  },
  parse(id, data) {
    if (!synced(id)) throw new Error(`${id} isn't a synced setting`);
    return parseSettingValue(id, data);
  },
  apply(ctx, id, incoming) {
    if (synced(id)) ctx.store.settings.set(id, incoming);
  },
  remove(ctx, id) {
    if (synced(id)) ctx.store.settings.reset([id]);
  },
  name: (id) => id,
};
