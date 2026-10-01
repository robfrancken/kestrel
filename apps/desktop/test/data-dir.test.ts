import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { resolveDataDir } from '../src/main/data-dir';

const appPath = path.resolve('/work/freetable/apps/desktop');
const defaultUserData = path.resolve('/home/someone/.config/FreeTable');
const devDir = path.resolve('/work/freetable/.freetable-dev');

describe('resolveDataDir', () => {
  it('uses FREETABLE_DATA_DIR when it is set', () => {
    const env = { FREETABLE_DATA_DIR: '/tmp/ft-a' };
    expect(resolveDataDir({ env, isPackaged: true, appPath, defaultUserData })).toBe(
      path.resolve('/tmp/ft-a'),
    );
  });

  it('ignores a blank FREETABLE_DATA_DIR', () => {
    expect(
      resolveDataDir({ env: { FREETABLE_DATA_DIR: '  ' }, isPackaged: false, appPath, defaultUserData }),
    ).toBe(devDir);
  });

  it('keeps dev data inside the worktree', () => {
    expect(resolveDataDir({ env: {}, isPackaged: false, appPath, defaultUserData })).toBe(devDir);
  });

  it('uses the OS user-data folder in packaged builds', () => {
    expect(resolveDataDir({ env: {}, isPackaged: true, appPath, defaultUserData })).toBe(defaultUserData);
  });
});
