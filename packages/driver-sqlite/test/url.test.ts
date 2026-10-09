import { describe, expect, it } from 'vitest';

import { parseSqliteUrl } from '../src/url';

describe('parseSqliteUrl', () => {
  it.each([
    ['sqlite:///Users/me/app.db', '/Users/me/app.db'],
    ['sqlite:///var/data/my%20file.sqlite3', '/var/data/my file.sqlite3'],
    ['sqlite://relative/app.db', 'relative/app.db'],
    ['sqlite://~/notes.db', '~/notes.db'],
    ['sqlite:///C:/Users/me/app.db', 'C:/Users/me/app.db'],
    ['sqlite://C:/Users/me/app.db', 'C:/Users/me/app.db'],
    ['sqlite://:memory:', ':memory:'],
    ['sqlite::memory:', ':memory:'],
    ['SQLITE:///x.db', '/x.db'],
  ])('reads the file from %s', (url, file) => {
    expect(parseSqliteUrl(url).draft).toMatchObject({ engine: 'sqlite', file });
  });

  it.each([
    ['/Users/me/app.db', '/Users/me/app.db'],
    ['./app.sqlite', './app.sqlite'],
    ['data/app.db3', 'data/app.db3'],
    ['~/notes.db', '~/notes.db'],
    ['C:\\Users\\me\\app.db', 'C:\\Users\\me\\app.db'],
    ['D:/data/app.sqlite', 'D:/data/app.sqlite'],
    ['\\\\server\\share\\app.db', '\\\\server\\share\\app.db'],
    ['  /trimmed.db  ', '/trimmed.db'],
  ])('accepts the plain path %s', (path, file) => {
    expect(parseSqliteUrl(path).draft).toMatchObject({ engine: 'sqlite', file });
  });

  it('warns that a relative path resolves against the working directory', () => {
    expect(parseSqliteUrl('app.db').warnings.join(' ')).toMatch(/relative/i);
    expect(parseSqliteUrl('/abs/app.db').warnings).toEqual([]);
    expect(parseSqliteUrl('C:\\abs\\app.db').warnings).toEqual([]);
    expect(parseSqliteUrl('~/app.db').warnings).toEqual([]);
  });

  it('reads the driver options from the query string and warns about the rest', () => {
    const { draft, warnings } = parseSqliteUrl(
      'sqlite:///x.db?create=1&foreignKeys=off&busyTimeoutMs=250&cache=shared',
    );
    expect(draft.options).toEqual({ create: 'true', foreignKeys: 'false', busyTimeoutMs: '250' });
    expect(warnings).toEqual([expect.stringContaining('cache')]);
  });

  it('rejects a bad busy timeout, another scheme and an empty path with INVALID_INPUT', () => {
    expect(() => parseSqliteUrl('sqlite:///x.db?busyTimeoutMs=soon')).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => parseSqliteUrl('postgres://localhost/db')).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => parseSqliteUrl('sqlite://')).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    expect(() => parseSqliteUrl('   ')).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  });
});
