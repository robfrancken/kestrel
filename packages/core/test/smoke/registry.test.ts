import { describe, expect, it } from 'vitest';

import { collectSmokeRunners, loadSmokeModules, smokeRunners, type SmokeCodeRunner } from '#core/smoke';

// Deploy Phase 4 plan §3.1.3: the smoke seam finds its runners in applets/<id>/smoke.ts at build time, as release gates
// are found, so deploy imports no applet. code's is the one that runs code (a lane amendment, Q14).

const runner: SmokeCodeRunner = {
  run: () => Promise.resolve({ kind: 'value', valueType: 'null', value: null, truthy: false }),
};

describe('the smoke runners', () => {
  it('finds code’s runner in the build', () => {
    expect(Object.keys(loadSmokeModules())).toEqual(['../applets/code/smoke.ts']);
    expect(smokeRunners().code).toBeDefined();
  });

  it('refuses a module without runners, and a second runner of code (a build mistake)', () => {
    expect(() => collectSmokeRunners({ 'a/smoke.ts': {} })).toThrow(
      expect.objectContaining({ code: 'INTERNAL' }),
    );
    expect(() =>
      collectSmokeRunners({ 'a/smoke.ts': { default: { code: runner } }, 'b/smoke.ts': { default: { code: runner } } }),
    ).toThrow(expect.objectContaining({ code: 'INTERNAL' }));
    expect(collectSmokeRunners({ 'a/smoke.ts': { default: {} } })).toEqual({});
  });
});
