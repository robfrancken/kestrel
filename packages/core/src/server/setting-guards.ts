import type { SettingKey } from '@suite/contracts';

import type { AppStore } from '#core/store/types';

// Settings an applet holds still (spec 01 §3.3: applets register through discovery, as their handlers are found). Each
// src/applets/<id>/setting-guard.ts default-exports a guard, which throws a SuiteError to refuse a change before
// settings.set or settings.reset writes it.

/** The values a change would give, by key, as the request sent them (the store parses them after). */
export type SettingChange = Partial<Record<SettingKey, unknown>>;

/** Throws to refuse `change`. */
export type SettingGuard = (store: AppStore, change: SettingChange) => void;

let discovered: SettingGuard[] | null = null;

/** Asks every applet's guard about `change`; the first refusal throws. */
export function guardSettings(store: AppStore, change: SettingChange): void {
  discovered ??= Object.values(
    import.meta.glob<{ default: SettingGuard }>('../applets/*/setting-guard.ts', { eager: true }),
  ).map((module) => module.default);
  for (const guard of discovered) guard(store, change);
}
