import { describe, expect, it } from 'vitest';

import { defaultFolder } from '../default-folder';
import { fileName, folderOf, joinPath, tildePath } from '../paths';

// Database 1.x §6.1: the first known of the tab's folder, the Project's last folder, its root, the last folder.

describe('defaultFolder', () => {
  it("starts in the tab's own file's folder", () => {
    expect(
      defaultFolder({
        tabFile: '/q/reports/orders.sql',
        project: { lastFolder: '/p/sql', rootPath: '/p' },
        lastFolder: '/elsewhere',
      }),
    ).toBe('/q/reports');
  });

  it("with a Project: its last folder, then its root, then the last folder used, then the dialog's", () => {
    const run = (
      project: { lastFolder: string | null; rootPath: string | null },
      lastFolder: string | null,
    ) => defaultFolder({ tabFile: null, project, lastFolder });
    expect(run({ lastFolder: '/p/sql', rootPath: '/p' }, '/elsewhere')).toBe('/p/sql');
    expect(run({ lastFolder: null, rootPath: '/p' }, '/elsewhere')).toBe('/p');
    expect(run({ lastFolder: null, rootPath: null }, '/elsewhere')).toBe('/elsewhere');
    expect(run({ lastFolder: null, rootPath: null }, null)).toBeUndefined();
  });

  it("without a Project: the last folder used, then the dialog's", () => {
    expect(defaultFolder({ tabFile: null, project: null, lastFolder: '/elsewhere' })).toBe('/elsewhere');
    expect(defaultFolder({ tabFile: null, project: null, lastFolder: null })).toBeUndefined();
  });
});

describe('paths', () => {
  it('splits and joins in either separator', () => {
    expect(fileName('/q/reports/orders.sql')).toBe('orders.sql');
    expect(fileName('C:\\q\\orders.sql')).toBe('orders.sql');
    expect(folderOf('/q/reports/orders.sql')).toBe('/q/reports');
    expect(folderOf('/orders.sql')).toBe('/');
    expect(folderOf('C:\\orders.sql')).toBe('C:\\');
    expect(joinPath('/q', 'a.sql', 'darwin')).toBe('/q/a.sql');
    expect(joinPath('C:\\q\\', 'a.sql', 'win32')).toBe('C:\\q\\a.sql');
    expect(joinPath('C:\\q', 'a.sql', 'win32')).toBe('C:\\q\\a.sql');
  });

  it('shows the home folder as ~', () => {
    expect(tildePath('/Users/dev/q/a.sql', '/Users/dev')).toBe('~/q/a.sql');
    expect(tildePath('/Users/devops/a.sql', '/Users/dev')).toBe('/Users/devops/a.sql');
    expect(tildePath('C:\\Users\\dev\\a.sql', 'C:\\Users\\dev\\')).toBe('~\\a.sql');
    expect(tildePath('/q/a.sql', null)).toBe('/q/a.sql');
  });
});
