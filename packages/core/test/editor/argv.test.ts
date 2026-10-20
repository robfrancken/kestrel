import { describe, expect, it } from 'vitest';

import { editorArgv, posixProgram, windowsLaunch } from '#core/editor/argv';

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
      program: 'C:\\bin\\subl.exe',
    });
  });

  it('runs a .cmd launcher through cmd.exe with every argument quoted and escaped', () => {
    const launch = windowsLaunch(['code', '-g', 'C:\\a b & calc "x" %OS%.php:1'], { env, exists });
    expect(launch.command).toBe('C:\\WINDOWS\\cmd.exe');
    expect(launch.verbatim).toBe(true);
    // ROB-121: the program the user is asked about is the launcher itself.
    expect(launch.program).toBe('C:\\code\\bin\\code.cmd');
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
      program: 'nope',
    });
  });
});

describe('posixProgram', () => {
  // An app started from the Finder or the Dock gets launchd's PATH, without Homebrew or the editors' own folders.
  const launchd = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
  const options = (files: string[], env: Record<string, string> = launchd) => ({
    env,
    home: '/Users/me',
    exists: (file: string) => files.includes(file),
  });

  it("finds a bare name on PATH first, then in the editors' usual folders", () => {
    expect(posixProgram('code', 'darwin', options(['/usr/bin/code']))).toBe('/usr/bin/code');
    const vscode = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code';
    expect(posixProgram('code', 'darwin', options([vscode]))).toBe(vscode);
    expect(posixProgram('subl', 'darwin', options(['/opt/homebrew/bin/subl']))).toBe(
      '/opt/homebrew/bin/subl',
    );
    const toolbox = '/Users/me/Library/Application Support/JetBrains/Toolbox/scripts/phpstorm';
    expect(posixProgram('phpstorm', 'darwin', options([toolbox]))).toBe(toolbox);
    expect(posixProgram('code', 'linux', options(['/snap/bin/code']))).toBe('/snap/bin/code');
  });

  it('leaves a path, or a name found nowhere, as it is', () => {
    expect(posixProgram('/opt/editor/bin/ed', 'darwin', options([]))).toBe('/opt/editor/bin/ed');
    expect(posixProgram('nope', 'darwin', options([]))).toBe('nope');
  });
});
