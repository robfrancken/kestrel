import { shallowRef, type ShallowRef } from 'vue';

// What the settings view shows. One per running app: `setup` creates it, the commands and the view read it.

export interface SettingsUi {
  open: ShallowRef<boolean>;
  /** The section on screen; null shows the first. */
  section: ShallowRef<string | null>;
  query: ShallowRef<string>;
}

let current: SettingsUi | null = null;

export function createSettingsUi(): SettingsUi {
  current = { open: shallowRef(false), section: shallowRef(null), query: shallowRef('') };
  return current;
}

export function useSettingsUi(): SettingsUi {
  return current ?? createSettingsUi();
}
