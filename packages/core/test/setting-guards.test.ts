import { describe, expect, it } from 'vitest';

import { collectSettingGuards, loadSettingGuardModules } from '#core/server/setting-guards';

// Applets' setting guards, found at build time in src/applets/<id>/setting-guard.ts as release gates are.

describe('collectSettingGuards', () => {
  it('finds the guards the build has', () => {
    expect(Object.keys(loadSettingGuardModules()).sort()).toEqual([
      '../applets/monitor/setting-guard.ts',
      '../applets/sites/setting-guard.ts',
    ]);
    expect(collectSettingGuards(loadSettingGuardModules())).toHaveLength(2);
  });

  it('refuses a guard file without a default export, as a build mistake', () => {
    expect(() => collectSettingGuards({ '../applets/x/setting-guard.ts': {} })).toThrow(
      expect.objectContaining({
        code: 'INTERNAL',
        message: expect.stringMatching(/x\/setting-guard\.ts/) as string,
      }),
    );
  });
});
