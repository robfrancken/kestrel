import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  cleanFileName,
  dialogDefaultPath,
  dialogGrants,
  grantStartFolder,
  isAllowedExternalUrl,
  keyStartFolder,
  lastGrantedFolder,
  openDialogOptions,
  openResult,
  saveResult,
  sqlFileGrants,
} from '../src/main/dialog-options';
import { t } from '../src/main/strings';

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

  // Local sites design §11.1 and its coordinator approval: a site's URL on loopback, with its port.
  it('allows http: only on a loopback host with an explicit port', () => {
    for (const url of [
      'http://127.0.0.1:8201',
      'http://127.0.0.1:8201/orders?page=2',
      'http://[::1]:8201/',
      'http://localhost:8201',
      'http://LOCALHOST:8201',
      'http://shop.localhost:8180/',
      'http://feature-x.shop.localhost:8180/login',
    ])
      expect(isAllowedExternalUrl(url), url).toBe(true);
    for (const url of [
      'http://example.com',
      'http://example.com:8201',
      'http://127.0.0.1.evil.com:8201',
      'http://localhost@evil.com',
      'http://localhost:8201@evil.com',
      'http://user:secret@127.0.0.1:8201',
      'http://user@localhost:8201',
      'http://192.168.1.10:8201',
      'http://10.0.0.1:8201',
      'http://127.0.0.2:8201',
      'http://[::ffff:127.0.0.1]:8201',
      'http://localhost.evil.com:8201',
      'http://evillocalhost:8201',
      'http://.localhost:8201',
      'http://localhost.:8201',
      'http://127.0.0.1',
      'http://localhost/',
    ])
      expect(isAllowedExternalUrl(url), url).toBe(false);
  });

  // Local sites Phase 3 plan §3.2.6 (WP 13.16e): a site's `.test` name, and a router name on port 80 once ports 80 and
  // 443 are on. Only the router's ports: none (80), or an unprivileged one.
  it('allows http: to a .test name, and to a router name without a port', () => {
    for (const url of [
      'http://shop.test',
      'http://shop.test/',
      'http://shop.test:80/orders',
      'http://shop.test:8180',
      'http://feature-x.shop.test:8180/login',
      'http://SHOP.TEST:8180',
      'http://xn--caf-dma.test:8180',
      'http://shop.localhost',
      'http://shop.localhost/orders',
      'http://feature-x.shop.localhost',
      'http://shop.test:1024',
      'http://shop.test:65535',
    ])
      expect(isAllowedExternalUrl(url), url).toBe(true);
  });

  it('refuses another TLD, credentials, odd ports and anything that only looks like .test', () => {
    for (const url of [
      'http://shop.test.evil.com',
      'http://shop.test.evil.com:8180',
      'http://evil.com/#.test',
      'http://evil.com/.test',
      'http://evil.com?.test',
      'http://test.example',
      'http://test',
      'http://test:8180',
      'http://.test',
      'http://shop..test',
      'http://shop.test.',
      'http://shop.testing',
      'http://shop_x.test',
      'http://evil.test@example.com',
      'http://user@shop.test',
      'http://user:secret@shop.test:8180',
      'http://shop.test:0',
      'http://shop.test:22',
      'http://shop.test:443',
      'http://shop.test:1023',
      'http://shop.test:65536',
      'http://shop.localhost:22',
      'http://localhost',
      'http://127.0.0.1',
      'http://[::1]',
      'file:///etc/hosts',
      'file://shop.test/etc/passwd',
      'javascript:alert(1)//shop.test',
      'ftp://shop.test',
      'ws://shop.test:8180',
    ])
      expect(isAllowedExternalUrl(url), url).toBe(false);
  });

  it('still allows any https: URL, a .test one included', () => {
    expect(isAllowedExternalUrl('https://shop.test')).toBe(true);
    expect(isAllowedExternalUrl('https://shop.test:8443/login')).toBe(true);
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

  // WP 5.2 PR 5: the driver file picked to install is granted for that alone.
  it('grants a .suitedriver file picked to install as plugin', () => {
    expect(dialogGrants({ grant: 'plugin' }, 'open', ['/d/csv.suitedriver'])).toEqual([
      { access: 'plugin', paths: ['/d/csv.suitedriver'] },
    ]);
  });

  it('grants nothing when the dialog was cancelled', () => {
    expect(dialogGrants({ grant: true, filters: [{ extensions: ['sql'] }] }, 'open', [])).toEqual([]);
  });
});

describe('where a granting dialog opens (review of #102)', () => {
  const exports = path.resolve('/Users/me/exports');

  it('keeps a clean file name from defaultPath, in the last granted folder or the system default', () => {
    for (const aimed of [
      path.resolve('/Users/me/Library/LaunchAgents/orders.csv'),
      '../../Library/LaunchAgents/orders.csv',
      'C:\\Users\\me\\AppData\\orders.csv',
      'orders.csv',
    ]) {
      expect(dialogDefaultPath({ defaultPath: aimed, grant: true }, 'save', null), aimed).toBe('orders.csv');
      expect(dialogDefaultPath({ defaultPath: aimed, grant: true }, 'save', exports), aimed).toBe(
        path.join(exports, 'orders.csv'),
      );
    }
    expect(dialogDefaultPath({ grant: true }, 'save', exports)).toBe(exports);
    expect(dialogDefaultPath({ grant: true }, 'save', null)).toBeUndefined();
  });

  it('never preselects a file the renderer names in an open dialog, or opens in its folder', () => {
    const key = path.resolve('/Users/me/.ssh/id_ed25519');
    expect(dialogDefaultPath({ defaultPath: key, grant: true }, 'open', null)).toBeUndefined();
    expect(dialogDefaultPath({ defaultPath: key, grant: true }, 'open', exports)).toBe(exports);
    expect(dialogDefaultPath({ grant: true }, 'directory', exports)).toBe(exports);
  });

  it("leaves a dialog that grants nothing where it asks (the SQL file dialogs open in the tab file's folder)", () => {
    const queries = path.resolve('/Users/me/queries');
    expect(dialogDefaultPath({ defaultPath: queries }, 'open', exports)).toBe(queries);
    expect(dialogDefaultPath({ defaultPath: 'q.sql' }, 'save', exports)).toBe('q.sql');
    expect(dialogDefaultPath({}, 'save', exports)).toBeUndefined();
  });

  it('cleans a file name: no folder, no leading dots, nothing Windows refuses', () => {
    expect(cleanFileName('.bashrc')).toBe('bashrc');
    expect(cleanFileName('../..')).toBeNull();
    expect(cleanFileName('a<b>:c"|?*\u0001.csv')).toBe('a_b__c_____.csv');
    expect(cleanFileName('report. ')).toBe('report');
    expect(cleanFileName(undefined)).toBeNull();
    expect(cleanFileName('x'.repeat(300))).toHaveLength(255);
  });

  // Review of #106.
  it("prefixes Windows device names, also with an extension, as the core's export names do", () => {
    for (const name of ['CON', 'prn', 'Aux.txt', 'NUL.csv', 'com1', 'COM9.sql', 'lpt1', 'LPT9.json'])
      expect(cleanFileName(name), name).toBe(`_${name}`);
    for (const name of ['CONSOLE.csv', 'com10', 'lpt10.txt', 'nullable.csv'])
      expect(cleanFileName(name), name).toBe(name);
  });

  it('cuts at 255 UTF-16 code units without splitting a surrogate pair', () => {
    const name = `${'x'.repeat(254)}😀.csv`;
    expect(cleanFileName(name)).toBe('x'.repeat(254));
    expect(cleanFileName(`${'x'.repeat(253)}😀.csv`)).toBe(`${'x'.repeat(253)}😀`);
  });

  it('drops bidi controls and other format characters, which can disguise an extension', () => {
    // "report<RLO>vsc.exe" shows as "reportexe.csv".
    expect(cleanFileName('report\u202evsc.exe')).toBe('reportvsc.exe');
    for (const control of [
      '\u202a',
      '\u202b',
      '\u202c',
      '\u202d',
      '\u2066',
      '\u2067',
      '\u2068',
      '\u2069',
      '\u200b',
      '\u200d',
      '\ufeff',
      '\u00ad',
    ])
      expect(cleanFileName(`a${control}b.csv`), JSON.stringify(control)).toBe('ab.csv');
  });

  it("starts granting dialogs in Documents, or home where that can't be found (review of #106)", () => {
    const documents = path.resolve('/Users/me/Documents');
    const home = path.resolve('/Users/me');
    expect(
      grantStartFolder(
        () => documents,
        home,
        () => true,
      ),
    ).toBe(documents);
    expect(
      grantStartFolder(
        () => documents,
        home,
        () => false,
      ),
    ).toBe(home);
    expect(
      grantStartFolder(
        () => '',
        home,
        () => true,
      ),
    ).toBe(home);
    expect(
      grantStartFolder(
        () => {
          throw new Error('no documents folder');
        },
        home,
        () => true,
      ),
    ).toBe(home);
  });

  it('remembers the folder of what a granting dialog returned, and nothing else', () => {
    const file = path.join(exports, 'orders.csv');
    expect(lastGrantedFolder({ grant: true }, 'save', [file], null)).toBe(exports);
    expect(lastGrantedFolder({ grant: true }, 'open', [file], null)).toBe(exports);
    expect(lastGrantedFolder({ grant: true }, 'directory', [exports], null)).toBe(exports);
    expect(lastGrantedFolder({ grant: true }, 'save', [], exports)).toBe(exports);
    expect(lastGrantedFolder({}, 'save', [path.resolve('/tmp/x.sql')], exports)).toBe(exports);
  });
});

// ROB-121.
describe('purpose grants', () => {
  it("dialogGrants: a purpose grants itself, and true keeps today's meaning", () => {
    expect(dialogGrants({ grant: 'key' }, 'open', ['/k/id'])).toEqual([{ access: 'key', paths: ['/k/id'] }]);
    expect(dialogGrants({ grant: 'import' }, 'open', ['/k/a.db'])).toEqual([
      { access: 'import', paths: ['/k/a.db'] },
    ]);
    expect(dialogGrants({ grant: 'database' }, 'save', ['/k/a.db'])).toEqual([
      { access: 'database', paths: ['/k/a.db'] },
    ]);
    expect(dialogGrants({ grant: 'project' }, 'directory', ['/k/p'])).toEqual([
      { access: 'project', paths: ['/k/p'] },
    ]);
    expect(dialogGrants({ grant: true }, 'open', ['/a'])).toEqual([{ access: 'read', paths: ['/a'] }]);
    expect(dialogGrants({ grant: true }, 'save', ['/a'])).toEqual([{ access: 'write', paths: ['/a'] }]);
    expect(dialogGrants({ grant: true }, 'directory', ['/a'])).toEqual([{ access: 'folder', paths: ['/a'] }]);
  });

  it("string grants count as granting: a 'database' open dialog ignores the renderer's defaultPath", () => {
    const aimed = path.resolve('/Users/me/Library/LaunchAgents');
    const last = path.resolve('/Users/me/data');
    expect(dialogDefaultPath({ defaultPath: aimed, grant: 'database' }, 'open', last)).toBe(last);
    expect(dialogDefaultPath({ defaultPath: aimed, grant: 'project' }, 'directory', null)).toBeUndefined();
  });

  it("a key dialog's result does not move the last granted folder", () => {
    const last = path.resolve('/Users/me/data');
    const key = path.resolve('/Users/me/.ssh/id_ed25519');
    expect(lastGrantedFolder({ grant: 'key' }, 'open', [key], last)).toBe(last);
    expect(lastGrantedFolder({ grant: 'database' }, 'open', [path.resolve('/Users/me/db/a.db')], last)).toBe(
      path.resolve('/Users/me/db'),
    );
  });

  it('a key dialog opens in ~/.ssh when there is one, and otherwise as other granting dialogs do', () => {
    const home = path.resolve('/Users/me');
    const ssh = path.join(home, '.ssh');
    expect(keyStartFolder(home, (folder) => folder === ssh)).toBe(ssh);
    expect(keyStartFolder(home, () => false)).toBeNull();
    const aimed = path.resolve('/Users/me/Library');
    expect(dialogDefaultPath({ defaultPath: aimed, grant: 'key' }, 'open', home, ssh)).toBe(ssh);
    expect(dialogDefaultPath({ defaultPath: aimed, grant: 'key' }, 'open', home, null)).toBe(home);
  });

  it("database, key and project dialogs use main's own title and message; the others keep the page's", () => {
    const key = t('dialog.key');
    expect(key).toContain('key file');
    expect(openDialogOptions({ title: 'Evil', grant: 'key' }, 'file', true)).toEqual({
      title: key,
      message: key,
      properties: ['openFile', 'showHiddenFiles'],
    });
    expect(openDialogOptions({ title: 'Evil', grant: 'database' }, 'file')).toMatchObject({
      title: t('dialog.database'),
      message: t('dialog.database'),
    });
    expect(openDialogOptions({ title: 'Evil', grant: 'project' }, 'directory')).toMatchObject({
      title: t('dialog.project'),
      message: t('dialog.project'),
    });
    expect(openDialogOptions({ title: 'Import', grant: 'import' }, 'file')).toEqual({
      title: 'Import',
      properties: ['openFile'],
    });
    expect(openDialogOptions({ title: 'Pick', grant: true }, 'file')).toEqual({
      title: 'Pick',
      properties: ['openFile'],
    });
  });

  it('cleanFileName checks device names after the cut, covers more of them, and keeps the length', () => {
    expect(cleanFileName('CON' + ' '.repeat(252) + 'x')).toBe('_CON');
    for (const name of ['COM0', 'LPT0', 'COM¹', 'COM³', 'LPT²', 'CONIN$', 'conout$.txt', 'COM0.csv'])
      expect(cleanFileName(name), name).toBe(`_${name}`);
    for (const name of ['COM10', 'CONIN', 'conout$x']) expect(cleanFileName(name), name).toBe(name);
    const long = cleanFileName(`CON.${'x'.repeat(260)}`);
    expect(long?.startsWith('_CON.')).toBe(true);
    expect(long?.length).toBeLessThanOrEqual(255);
    const full = `NUL.${'x'.repeat(251)}`;
    expect(full).toHaveLength(255);
    expect(cleanFileName(full)?.length).toBeLessThanOrEqual(255);
  });
});
