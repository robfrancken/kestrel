import { defaultSettings, suiteError, type SettingKey, type Settings } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

// Typed settings, refreshed on settings.changed (WP 0.4 item 12). Starts at the defaults until the core answers.

export const useSettingsStore = defineStore('settings', () => {
  const settings = shallowRef<Settings>(defaultSettings());
  let core: CoreClient | null = null;

  async function load(client: CoreClient): Promise<() => void> {
    core = client;
    const off = client.on('settings.changed', (event) => {
      settings.value = event.settings;
    });
    settings.value = await client.settings.get();
    return off;
  }

  function get<K extends SettingKey>(key: K): Settings[K] {
    return settings.value[key];
  }

  async function set<K extends SettingKey>(key: K, value: Settings[K]): Promise<void> {
    if (!core) throw suiteError('INTERNAL', 'Settings are not loaded yet');
    settings.value = await core.settings.set({ key, value });
  }

  return { settings, load, get, set };
});
