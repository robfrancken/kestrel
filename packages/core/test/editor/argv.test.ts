import { describe, expect, it } from 'vitest';

import { editorArgv, windowsLaunch } from '../../src/editor/argv';

// The editor command (setting shell.editorCommand) becomes argv without a shell: placeholders are replaced after
// splitting, so a value never becomes two arguments (suite principles §5.3, F4 global constraints).

const values = { path: '/shop/app/User.php', line: 12, column: 3 };

describe('editorArgv', () => {
  it.each<[string, string[]]>([
    ['code -g {path}:{line}:{column}', ['code', '-g', '/shop/app/User.php:12:3']],
    ['phpstorm --line {line} {path}', ['phpstorm', '--line', '12', '/shop/app/User.php']],
    ['subl {path}:{line}', ['subl', '/shop/app/User.php:12']],
    ['  vim   +{line}   {path}  ', ['vim', '+12', '/shop/app/User.php']],
    ['"/Applications/My Editor.app/x" {path}', ['/Applications/My Editor.app/x', '/shop/app/User.php']],
    ["'it''s' {path}", ['its', '/shop/app/User.php']],
    ['"a \\"quoted\\" \\\\ name" {path}', ['a "quoted" \\ name', '/shop/app/User.php']],
    [
      '"C:\\Program Files\\Editor\\ed.exe" {path}',
      ['C:\\Program Files\\Editor\\ed.exe', '/shop/app/User.php'],
    ],
    ['C:\\tools\\subl.exe {path}', ['C:\\tools\\subl.exe', '/shop/app/User.php']],
    ['x --goto="{path}:{line}"', ['x', '--goto=/shop/app/User.php:12']],
  ])('%s', (template, expected) => {
    expect(editorArgv(template, values)).toEqual(expected);
  });

  it('appends the path when the template has no {path}', () => {
    expect(editorArgv('mate -w', values)).toEqual(['mate', '-w', '/shop/app/User.php']);
  });

  it('never splits or re-reads a substituted value', () => {
    const tricky = { path: '/tmp/a b; rm -rf ~ $(id) {line}.php', line: 1, column: 1 };
    expect(editorArgv('code -g {path}:{line}', tricky)).toEqual([
      'code',
      '-g',
      '/tmp/a b; rm -rf ~ $(id) {line}.php:1',
    ]);
  });

  it('rejects an unclosed quote with INVALID_INPUT and an empty command with UNSUPPORTED', () => {
    expect(() => editorArgv('"code {path}', values)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
    expect(() => editorArgv('   ', values)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
  });
});

describe('windowsLaunch', () => {
  const env = {
    PATH: 'C:\\bin;C:\\code\\bin',
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    ComSpec: 'C:\\WINDOWS\\cmd.exe',
  };
  const files = new Set(['C:\\code\\bin\\code.cmd', 'C:\\bin\\subl.exe']);
  const exists = (file: string) => files.has(file);

  it('resolves a bare program through PATH and PATHEXT and runs an .exe directly', () => {
    expect(windowsLaunch(['subl', 'C:\\shop\\a.php:3'], { env, exists })).toEqual({
      command: 'C:\\bin\\subl.exe',
      args: ['C:\\shop\\a.php:3'],
      verbatim: false,
    });
  });

  it('runs a .cmd launcher through cmd.exe with every argument quoted and escaped', () => {
    const launch = windowsLaunch(['code', '-g', 'C:\\a b & calc "x" %OS%.php:1'], { env, exists });
    expect(launch.command).toBe('C:\\WINDOWS\\cmd.exe');
    expect(launch.verbatim).toBe(true);
    expect(launch.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(launch.args[3]).toBe(
      '"C:\\code\\bin\\code.cmd ^"-g^" ^"C:\\a^ b^ ^&^ calc^ \\^"x\\^"^ ^%OS^%.php:1^""',
    );
  });

  it('leaves an unknown program alone, so spawning it reports it missing', () => {
    expect(windowsLaunch(['nope', 'a'], { env, exists })).toEqual({
      command: 'nope',
      args: ['a'],
      verbatim: false,
    });
  });
});
