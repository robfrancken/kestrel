import { describe, expect, it } from 'vitest';

import { which, windowsSystemProgram, type ToolFileSystem } from '#core/util/which';

const fsWith = (files: string[]): ToolFileSystem => ({
  isFile: (file) => files.includes(file),
  list: () => [],
});

describe('which', () => {
  it('searches PATH in order', () => {
    const fs = fsWith(['/a/tool', '/b/tool']);
    expect(which('tool', { pathEnv: '/b:/a', platform: 'linux', fs })).toBe('/b/tool');
  });

  it('skips empty PATH entries and handles an empty or missing PATH', () => {
    const fs = fsWith(['/a/tool']);
    expect(which('tool', { pathEnv: '::/a:', platform: 'linux', fs })).toBe('/a/tool');
    expect(which('tool', { pathEnv: '', platform: 'linux', fs })).toBeNull();
    expect(which('tool', { pathEnv: undefined, platform: 'linux', fs })).toBeNull();
  });

  it('searches the extra directories after PATH', () => {
    const fs = fsWith(['/a/tool', '/extra/tool', '/extra/only']);
    const search = { pathEnv: '/a', platform: 'linux' as const, fs, extraDirs: ['/extra'] };
    expect(which('tool', search)).toBe('/a/tool');
    expect(which('only', search)).toBe('/extra/only');
  });

  it('tries .exe on Windows by default, with ; separated PATH', () => {
    const fs = fsWith(['C:\\b\\tool.exe']);
    expect(which('tool', { pathEnv: 'C:\\a;;C:\\b', platform: 'win32', fs })).toBe('C:\\b\\tool.exe');
  });

  it('tries the Windows extensions in order', () => {
    const fs = fsWith(['C:\\a\\tool.com', 'C:\\a\\tool.exe']);
    const search = { pathEnv: 'C:\\a', platform: 'win32' as const, fs };
    expect(which('tool', { ...search, extensions: ['.exe', '.com'] })).toBe('C:\\a\\tool.exe');
    expect(which('tool', { ...search, extensions: ['.com', '.exe'] })).toBe('C:\\a\\tool.com');
  });

  it('tries a name that already ends in an extension as is first (case-insensitive)', () => {
    const fs = fsWith(['C:\\a\\Tool.EXE']);
    expect(which('Tool.EXE', { pathEnv: 'C:\\a', platform: 'win32', fs })).toBe('C:\\a\\Tool.EXE');
  });

  it('does not add an extension off Windows', () => {
    const fs = fsWith(['/a/tool.exe']);
    expect(which('tool', { pathEnv: '/a', platform: 'linux', fs })).toBeNull();
  });

  it('never searches a name with a path separator', () => {
    const fs = fsWith(['/a/bin/tool', '/bin/tool', '/abs/tool']);
    expect(which('bin/tool', { pathEnv: '/a', platform: 'linux', fs })).toBeNull();
    expect(which('/abs/tool', { pathEnv: '/a', platform: 'linux', fs })).toBeNull();
    const win = fsWith(['C:\\a\\sub\\tool.exe']);
    expect(which('sub\\tool', { pathEnv: 'C:\\a', platform: 'win32', fs: win })).toBeNull();
    // A backslash is an ordinary character off Windows.
    expect(which('a\\tool', { pathEnv: '/a', platform: 'linux', fs: fsWith(['/a/a\\tool']) })).toBe(
      '/a/a\\tool',
    );
  });
});

describe('windowsSystemProgram', () => {
  it("names a program of Windows by its full path under %SystemRoot%'s System32", () => {
    expect(windowsSystemProgram('cmd.exe', { SystemRoot: 'D:\\Win' })).toBe('D:\\Win\\System32\\cmd.exe');
    expect(
      windowsSystemProgram('WindowsPowerShell\\v1.0\\powershell.exe', { SYSTEMROOT: 'C:\\WINDOWS' }),
    ).toBe('C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  });

  it('falls back to C:\\Windows when %SystemRoot% is missing or not a drive path', () => {
    for (const env of [{}, { SystemRoot: 'Windows' }, { SystemRoot: '\\\\server\\share' }])
      expect(windowsSystemProgram('taskkill.exe', env)).toBe('C:\\Windows\\System32\\taskkill.exe');
  });
});
