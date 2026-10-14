import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  classify,
  deepRelativeAlias,
  isTestFile,
  packageDir,
  packageName,
  resolveAlias,
  toRepoRelative,
} from '../src/paths.js';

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
      'packages/core/src/applets/code/handlers/run.ts',
      { kind: 'package', name: 'core', area: 'package', applet: 'code' },
    ],
    [
      'packages/contracts/src/applets/code/methods.ts',
      { kind: 'package', name: 'contracts', area: 'package', applet: 'code' },
    ],
    [
      'packages/mock-core/src/applets/code/handlers/run.ts',
      { kind: 'package', name: 'mock-core', area: 'package', applet: 'code' },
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

describe('packageName and packageDir', () => {
  it.each([
    ['packages/app/src/shell/App.vue', 'app', 'packages/app'],
    ['packages/ui-kit/src/common/x.ts', 'ui-kit', 'packages/ui-kit'],
    ['apps/desktop/src/main/index.ts', 'desktop', 'apps/desktop'],
  ])('%s belongs to %s in %s', (file, name, dir) => {
    expect(packageName(classify(file))).toBe(name);
    expect(packageDir(name)).toBe(dir);
  });

  it('is null outside packages/ and apps/desktop', () => {
    expect(packageName(classify('scripts/tool.mjs'))).toBeNull();
  });
});

describe('resolveAlias', () => {
  it.each([
    ['#app/shell/types', { name: 'app', path: 'packages/app/src/shell/types' }],
    ['#ui-kit/lib/utils.js', { name: 'ui-kit', path: 'packages/ui-kit/src/lib/utils.js' }],
    ['#desktop/shared/lazy-module', { name: 'desktop', path: 'apps/desktop/src/shared/lazy-module' }],
    // Climbing out of the prefix's folder lands where the import really goes, so no check can be dodged.
    ['#app/../../core/src/index', { name: 'app', path: 'packages/core/src/index' }],
    ['#app/features/../features/query/store', { name: 'app', path: 'packages/app/src/features/query/store' }],
  ])('%s', (source, expected) => {
    expect(resolveAlias(source)).toEqual(expected);
  });

  it.each(['@suite/app', './x', '../../x', 'vue'])('ignores %s', (source) => {
    expect(resolveAlias(source)).toBeNull();
  });
});

describe('deepRelativeAlias', () => {
  const file = '/repo/packages/app/src/applets/database/features/explorer/components/Tree.vue';

  it.each([
    ['../../../../../shell/types', { name: 'app', alias: '#app/shell/types' }],
    ['../../../../../shell/types.js', { name: 'app', alias: '#app/shell/types.js' }],
    ['../../query/Panel.vue', { name: 'app', alias: '#app/applets/database/features/query/Panel.vue' }],
  ])('rewrites %s', (source, expected) => {
    expect(deepRelativeAlias('/repo', file, source, path.posix)).toEqual(expected);
  });

  it('rewrites a test file outside src/ that climbs into src/', () => {
    expect(
      deepRelativeAlias(
        '/repo',
        '/repo/packages/core/test/applets/run.test.ts',
        '../../src/server/rpc',
        path.posix,
      ),
    ).toEqual({ name: 'core', alias: '#core/server/rpc' });
  });

  it.each(['../../src', '../../src/'])('rewrites %s, the src/ folder itself, to its index', (source) => {
    expect(
      deepRelativeAlias('/repo', '/repo/packages/core/test/runtime/handlers.test.ts', source, path.posix),
    ).toEqual({ name: 'core', alias: '#core/index' });
  });

  it('uses #desktop/ for apps/desktop', () => {
    expect(
      deepRelativeAlias(
        '/repo',
        '/repo/apps/desktop/src/main/menu/build.ts',
        '../../shared/paths',
        path.posix,
      ),
    ).toEqual({ name: 'desktop', alias: '#desktop/shared/paths' });
  });

  it.each([
    ['./helper', 'the same folder'],
    ['../explorer/feature', 'a sibling folder'],
    ['../../../../../../package.json', "a file outside the package's src/"],
    ['../../../../../../../core/src/index', 'another package'],
    ['#app/shell/types', 'an alias already'],
    ['@suite/contracts', 'a package name'],
  ])('leaves %s alone (%s)', (source) => {
    expect(deepRelativeAlias('/repo', file, source, path.posix)).toBeNull();
  });

  it('leaves files outside packages/ and apps/desktop alone', () => {
    expect(
      deepRelativeAlias('/repo', '/repo/e2e/specs/a/b.spec.ts', '../../fixtures/app', path.posix),
    ).toBeNull();
  });

  it('handles Windows drive letters and backslashes', () => {
    expect(
      deepRelativeAlias(
        'D:\\a\\suite',
        'D:\\a\\suite\\packages\\app\\src\\applets\\database\\applet.ts',
        '../../shell/types',
        path.win32,
      ),
    ).toEqual({ name: 'app', alias: '#app/shell/types' });
  });
});
