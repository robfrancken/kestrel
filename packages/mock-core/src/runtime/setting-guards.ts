import { suiteError, type Settings } from '@suite/contracts';

import type { MockState } from './state';

// As the core's server/setting-guards.ts: each src/applets/<id>/setting-guard.ts default-exports a guard, which throws
// a SuiteError to refuse a change before settings.set or settings.reset writes it.

/** The values a change would give, by key, parsed. */
export type SettingChange = Partial<Settings>;

/** Throws to refuse `change`. */
export type MockSettingGuard = (mock: MockState, change: SettingChange) => void;

export type MockSettingGuardModule = { default?: MockSettingGuard };

/** The guard modules in src/applets/<id>/setting-guard.ts, found at build time. */
export function loadSettingGuardModules(): Record<string, MockSettingGuardModule> {
  return import.meta.glob<MockSettingGuardModule>('../applets/*/setting-guard.ts', { eager: true });
}

/** The guards of `modules`; INTERNAL for a file without one (a build mistake). */
export function collectSettingGuards(modules: Record<string, MockSettingGuardModule>): MockSettingGuard[] {
  return Object.entries(modules).map(([file, module]) => {
    if (!module.default) throw suiteError('INTERNAL', `${file} exports no setting guard`);
    return module.default;
  });
}

let discovered: MockSettingGuard[] | null = null;

/** Asks every applet's guard about `change`, whose values are parsed; the first refusal throws. */
export function guardSettings(mock: MockState, change: SettingChange): void {
  discovered ??= collectSettingGuards(loadSettingGuardModules());
  for (const guard of discovered) guard(mock, change);
}
