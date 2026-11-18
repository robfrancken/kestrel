import { suiteError, type Settings } from '@suite/contracts';

import type { AppStore } from '#core/store/types';

// Settings an applet holds still (spec 01 §3.3: applets register through discovery, as their handlers are found). Each
// src/applets/<id>/setting-guard.ts default-exports a guard, which throws a SuiteError to refuse a change before
// settings.set or settings.reset writes it.

/** The values a change would give, by key, parsed. */
export type SettingChange = Partial<Settings>;

/** Throws to refuse `change`. */
export type SettingGuard = (store: AppStore, change: SettingChange) => void;

export type SettingGuardModule = { default?: SettingGuard };

/** The guard modules in src/applets/<id>/setting-guard.ts, found at build time. */
export function loadSettingGuardModules(): Record<string, SettingGuardModule> {
  return import.meta.glob<SettingGuardModule>('../applets/*/setting-guard.ts', { eager: true });
}

/** The guards of `modules`; INTERNAL for a file without one (a build mistake). */
export function collectSettingGuards(modules: Record<string, SettingGuardModule>): SettingGuard[] {
  return Object.entries(modules).map(([file, module]) => {
    if (!module.default) throw suiteError('INTERNAL', `${file} exports no setting guard`);
    return module.default;
  });
}

let discovered: SettingGuard[] | null = null;

/** Asks every applet's guard about `change`, whose values are parsed; the first refusal throws. */
export function guardSettings(store: AppStore, change: SettingChange): void {
  discovered ??= collectSettingGuards(loadSettingGuardModules());
  for (const guard of discovered) guard(store, change);
}
