import { describe, expect, it } from 'vitest';

import {
  dialogGrants,
  isAllowedExternalUrl,
  openDialogOptions,
  openResult,
  saveResult,
  sqlFileGrants,
} from '../src/main/dialog-options';

describe('isAllowedExternalUrl', () => {
  it('allows https: and mailto: only', () => {
    expect(isAllowedExternalUrl('https://example.com/docs')).toBe(true);
    expect(isAllowedExternalUrl('mailto:someone@example.com')).toBe(true);
    for (const url of [
      'http://example.com',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'smb://host/share',
      'HTTPS//nope',
      '',
      'not a url',
    ])
      expect(isAllowedExternalUrl(url)).toBe(false);
  });
});

describe('dialog options and results', () => {
  it('builds open-dialog properties from the request', () => {
    expect(openDialogOptions({ title: 'Pick', multiple: true }, 'file')).toEqual({
      title: 'Pick',
      properties: ['openFile', 'multiSelections'],
    });
    expect(openDialogOptions({ filters: [{ name: 'SQL', extensions: ['sql'] }] }, 'file')).toEqual({
      filters: [{ name: 'SQL', extensions: ['sql'] }],
      properties: ['openFile'],
    });
    expect(openDialogOptions({}, 'directory')).toEqual({ properties: ['openDirectory', 'createDirectory'] });
  });

  it('opens the file dialog in the default folder asked for', () => {
    expect(openDialogOptions({ defaultPath: '/Users/dev/queries', multiple: true }, 'file')).toEqual({
      defaultPath: '/Users/dev/queries',
      properties: ['openFile', 'multiSelections'],
    });
  });

  it('returns paths, or null when cancelled', () => {
    expect(openResult({ canceled: false, filePaths: ['/a', '/b'] })).toEqual(['/a', '/b']);
    expect(openResult({ canceled: true, filePaths: [] })).toBeNull();
    expect(openResult({ canceled: false, filePaths: [] })).toBeNull();
    expect(saveResult({ canceled: false, filePath: '/x.sql' })).toBe('/x.sql');
    expect(saveResult({ canceled: true, filePath: '' })).toBeNull();
  });
});

describe('which dialog results become SQL file grants (ROB-89)', () => {
  const sqlFilters = [
    { name: 'SQL files', extensions: ['sql'] },
    { name: 'All files', extensions: ['*'] },
  ];

  it('grants only what a dialog whose filter is .sql alone returns, and only .sql files', () => {
    expect(sqlFileGrants({ filters: sqlFilters }, ['/q/a.sql', '/q/B.SQL', '/q/notes.txt'])).toEqual([
      '/q/a.sql',
      '/q/B.SQL',
    ]);
    // Run SQL file and the SQL-format export have that filter too.
    expect(sqlFileGrants({ filters: [{ extensions: ['SQL'] }] }, ['/q/a.sql'])).toEqual(['/q/a.sql']);
  });

  it('grants nothing from a dialog without a filter for .sql alone: keys, tools, scripts, imports, exports', () => {
    for (const request of [
      {},
      { title: 'SSH key' },
      { filters: [{ name: 'Keys', extensions: ['pem', 'key'] }] },
      { filters: [{ name: 'All files', extensions: ['*'] }] },
      { filters: [{ name: 'CSV', extensions: ['csv'] }] },
      { filters: [{ name: 'SQL dumps', extensions: ['sql', 'dump'] }] },
      { filters: [{ name: 'SQL or anything', extensions: ['sql', '*'] }] },
    ])
      expect(
        sqlFileGrants(request, ['/home/me/.ssh/id_ed25519', '/q/dump.sql']),
        JSON.stringify(request),
      ).toEqual([]);
  });
});

describe('which dialog results the core may read or write (ROB-99)', () => {
  it('grants what a dialog with grant returns: open to read, save to write, directory as a folder', () => {
    expect(dialogGrants({ grant: true }, 'open', ['/d/a.csv', '/d/b.csv'])).toEqual([
      { access: 'read', paths: ['/d/a.csv', '/d/b.csv'] },
    ]);
    expect(dialogGrants({ grant: true, filters: [{ extensions: ['csv'] }] }, 'save', ['/d/out.csv'])).toEqual(
      [{ access: 'write', paths: ['/d/out.csv'] }],
    );
    expect(dialogGrants({ grant: true }, 'directory', ['/d/exports'])).toEqual([
      { access: 'folder', paths: ['/d/exports'] },
    ]);
  });

  it('grants nothing from a dialog without grant: SSH and TLS keys, tools, commands, Project and run folders', () => {
    for (const request of [
      {},
      { title: 'SSH key' },
      { grant: false },
      { filters: [{ extensions: ['pem'] }] },
    ])
      for (const kind of ['open', 'save', 'directory'] as const)
        expect(dialogGrants(request, kind, ['/home/me/.ssh/id_ed25519']), JSON.stringify(request)).toEqual(
          [],
        );
  });

  it('keeps the SQL file grants as they were, and adds the read grant when the SQL dialog asks for one', () => {
    const sql = { filters: [{ name: 'SQL', extensions: ['sql'] }] };
    expect(dialogGrants(sql, 'open', ['/q/a.sql'])).toEqual([{ access: 'sql', paths: ['/q/a.sql'] }]);
    expect(dialogGrants(sql, 'save', ['/q/a.sql'])).toEqual([{ access: 'sql', paths: ['/q/a.sql'] }]);
    // Run SQL file: a query tab may open the file too, and the core runs it.
    expect(dialogGrants({ ...sql, grant: true }, 'open', ['/q/a.sql'])).toEqual([
      { access: 'sql', paths: ['/q/a.sql'] },
      { access: 'read', paths: ['/q/a.sql'] },
    ]);
  });

  it('grants nothing when the dialog was cancelled', () => {
    expect(dialogGrants({ grant: true, filters: [{ extensions: ['sql'] }] }, 'open', [])).toEqual([]);
  });
});
