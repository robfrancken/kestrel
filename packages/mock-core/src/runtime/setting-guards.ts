import type { SettingKey } from '@suite/contracts';

import type { MockState } from './state';

// As the core's server/setting-guards.ts: each src/applets/<id>/setting-guard.ts default-exports a guard, which throws
// a SuiteError to refuse a change before settings.set or settings.reset writes it.

/** The values a change would give, by key, as the request sent them. */
export type SettingChange = Partial<Record<SettingKey, unknown>>;

/** Throws to refuse `change`. */
export type MockSettingGuard = (mock: MockState, change: SettingChange) => void;

let discovered: MockSettingGuard[] | null = null;

/** Asks every applet's guard about `change`; the first refusal throws. */
export function guardSettings(mock: MockState, change: SettingChange): void {
  discovered ??= Object.values(
    import.meta.glob<{ default: MockSettingGuard }>('../applets/*/setting-guard.ts', { eager: true }),
  ).map((module) => module.default);
  for (const guard of discovered) guard(mock, change);
}
