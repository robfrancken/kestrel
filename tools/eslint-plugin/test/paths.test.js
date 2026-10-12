import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { classify, isTestFile, toRepoRelative } from '../src/paths.js';

describe('toRepoRelative', () => {
  it('returns a forward-slash path inside the repository', () => {
    expect(toRepoRelative('/repo', '/repo/packages/contracts/src/a.ts', path.posix)).toBe(
      'packages/contracts/src/a.ts',
    );
  });

  it('handles Windows drive letters and backslashes', () => {
    expect(toRepoRelative('D:\\a\\suite', 'D:\\a\\suite\\packages\\core\\src\\x.ts', path.win32)).toBe(
      'packages/core/src/x.ts',
    );
  });

  it('returns null outside the repository or on another drive', () => {
    expect(toRepoRelative('/repo', '/elsewhere/a.ts', path.posix)).toBeNull();
    expect(toRepoRelative('D:\\a\\suite', 'E:\\other\\a.ts', path.win32)).toBeNull();
  });
});

describe('classify', () => {
  it.each([
    ['packages/contracts/src/a.ts', { kind: 'package', name: 'contracts', area: 'package' }],
    [
      'packages/ui-kit/src/common/button/CommonButton.vue',
      { kind: 'package', name: 'ui-kit', area: 'common' },
    ],
    ['packages/ui-kit/src/ui/button/Button.vue', { kind: 'package', name: 'ui-kit', area: 'ui' }],
    ['packages/app/src/features/query/feature.ts', { kind: 'package', name: 'app', area: 'feature:query' }],
    ['packages/app/src/shell/App.vue', { kind: 'package', name: 'app', area: 'shell' }],
    [
      'packages/app/src/applets/database/features/query/feature.ts',
      { kind: 'package', name: 'app', area: 'feature:database/query', applet: 'database' },
    ],
    [
      'packages/app/src/applets/database/applet.ts',
      { kind: 'package', name: 'app', area: 'applet:database', applet: 'database' },
    ],
    [
      'packages/core/src/applets/scratchpad/handlers/run.ts',
      { kind: 'package', name: 'core', area: 'package', applet: 'scratchpad' },
    ],
    [
      'packages/contracts/src/applets/scratchpad/methods.ts',
      { kind: 'package', name: 'contracts', area: 'package', applet: 'scratchpad' },
    ],
    [
      'packages/mock-core/src/applets/scratchpad/handlers/run.ts',
      { kind: 'package', name: 'mock-core', area: 'package', applet: 'scratchpad' },
    ],
    ['packages/grid/src/applets/x/a.ts', { kind: 'package', name: 'grid', area: 'package' }],
    ['packages/app/test/browser/flow.test.ts', { kind: 'package', name: 'app', area: 'package' }],
    ['apps/desktop/src/main/index.ts', { kind: 'desktop' }],
    ['scripts/placeholder.mjs', { kind: 'other' }],
  ])('%s', (file, expected) => {
    expect(classify(file)).toEqual(expected);
  });
});

describe('isTestFile', () => {
  it.each([
    ['packages/rpc/test/port.test.ts', true],
    ['packages/rpc/src/port.test.ts', true],
    ['packages/app/src/features/a/__tests__/x.ts', true],
    ['apps/desktop/test/smoke.e2e.ts', true],
    ['packages/rpc/src/port.ts', false],
  ])('%s → %s', (file, expected) => {
    expect(isTestFile(file)).toBe(expected);
  });
});
