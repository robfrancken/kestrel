import { describe, expect, it } from 'vitest';

import { nodeRuntimeCandidates, phpRuntimeCandidates, type RuntimeSearch } from '#core/runtimes/candidates';

import { fakeFs } from './fake-fs';

// Local sites design §3.2: where each OS keeps PHP and Node, each candidate once, in order, with its source.

const MAC_HOME = '/Users/ada';
const LINUX_HOME = '/home/ada';
const WIN_HOME = 'C:\\Users\\ada';

function search(
  platform: 'darwin' | 'linux' | 'win32',
  files: string[],
  pathEnv: string,
  env: NodeJS.ProcessEnv = {},
): RuntimeSearch {
  const home = platform === 'win32' ? WIN_HOME : platform === 'darwin' ? MAC_HOME : LINUX_HOME;
  return { platform, home, pathEnv, env, fs: fakeFs(platform, files) };
}

describe('phpRuntimeCandidates', () => {
  it('finds PATH, Herd, Homebrew and its kegs, MacPorts and /usr/bin/php on macOS', () => {
    const herd = `${MAC_HOME}/Library/Application Support/Herd/bin`;
    const files = [
      `${MAC_HOME}/.local/share/lerd/bin/php`,
      '/opt/homebrew/bin/php',
      '/opt/homebrew/opt/php@8.3/bin/php',
      '/opt/homebrew/opt/php@8.5/bin/php',
      '/opt/homebrew/opt/node/bin/node',
      '/opt/local/bin/php82',
      '/opt/local/bin/php83',
      '/opt/local/bin/php-config83',
      '/opt/local/bin/phpize82',
      `${herd}/php`,
      `${herd}/php84`,
      `${herd}/composer`,
      '/usr/local/bin/php',
      '/usr/bin/php',
    ];
    const pathEnv = `${MAC_HOME}/.local/share/lerd/bin:/opt/homebrew/bin:relative/bin:/bin`;
    expect(phpRuntimeCandidates(search('darwin', files, pathEnv))).toEqual([
      { binary: `${MAC_HOME}/.local/share/lerd/bin/php`, source: 'path' },
      { binary: '/opt/homebrew/bin/php', source: 'homebrew' },
      { binary: `${herd}/php`, source: 'herd' },
      { binary: `${herd}/php84`, source: 'herd' },
      { binary: '/usr/local/bin/php', source: 'homebrew' },
      { binary: '/opt/homebrew/opt/php@8.5/bin/php', source: 'homebrew' },
      { binary: '/opt/homebrew/opt/php@8.3/bin/php', source: 'homebrew' },
      { binary: '/opt/local/bin/php83', source: 'macports' },
      { binary: '/opt/local/bin/php82', source: 'macports' },
      { binary: '/usr/bin/php', source: 'system' },
    ]);
  });

  // Hunt 7 S9: Homebrew's bin link and the current keg are one program, so the pickers listed one PHP twice.
  it('lists a program once when two paths lead to it, under the first path found', () => {
    const cellar = '/opt/homebrew/Cellar/php/8.5.11_1/bin/php';
    const files = [
      '/opt/homebrew/bin/php',
      '/opt/homebrew/opt/php@8.5/bin/php',
      '/opt/homebrew/opt/php@8.3/bin/php',
      cellar,
    ];
    const links: Record<string, string> = {
      '/opt/homebrew/bin/php': cellar,
      '/opt/homebrew/opt/php@8.5/bin/php': cellar,
    };
    const found = search('darwin', files, '/opt/homebrew/bin:/bin');
    found.fs = { ...found.fs, realPath: (file) => links[file] ?? file };
    expect(phpRuntimeCandidates(found)).toEqual([
      { binary: '/opt/homebrew/bin/php', source: 'homebrew' },
      { binary: '/opt/homebrew/opt/php@8.3/bin/php', source: 'homebrew' },
    ]);
  });

  it('lists only files that exist', () => {
    expect(phpRuntimeCandidates(search('darwin', [], '/usr/bin:/bin'))).toEqual([]);
    expect(phpRuntimeCandidates(search('linux', [], ''))).toEqual([]);
  });

  it('finds PATH, Herd behind its php.bat, Scoop, Laragon and XAMPP on Windows', () => {
    const herd = `${WIN_HOME}\\.config\\herd\\bin`;
    const files = [
      `${herd}\\php.bat`,
      `${herd}\\php83\\php.exe`,
      `${herd}\\php84\\php.exe`,
      `${herd}\\nginx\\nginx.exe`,
      'C:\\tools\\php\\php.exe',
      `${WIN_HOME}\\scoop\\apps\\php\\current\\php.exe`,
      `${WIN_HOME}\\scoop\\apps\\php82\\current\\php.exe`,
      `${WIN_HOME}\\scoop\\apps\\nodejs\\current\\node.exe`,
      'C:\\laragon\\bin\\php\\php-8.1.2-nts-Win32-vc15-x64\\php.exe',
      'C:\\laragon\\bin\\php\\php-8.3.10-Win32-vs16-x64\\php.exe',
      'C:\\xampp\\php\\php.exe',
    ];
    const pathEnv = `"C:\\tools\\php";${herd};C:\\Windows\\system32`;
    expect(phpRuntimeCandidates(search('win32', files, pathEnv))).toEqual([
      { binary: 'C:\\tools\\php\\php.exe', source: 'path' },
      { binary: `${herd}\\php.bat`, source: 'herd' },
      { binary: `${herd}\\php84\\php.exe`, source: 'herd' },
      { binary: `${herd}\\php83\\php.exe`, source: 'herd' },
      { binary: `${WIN_HOME}\\scoop\\apps\\php82\\current\\php.exe`, source: 'scoop' },
      { binary: `${WIN_HOME}\\scoop\\apps\\php\\current\\php.exe`, source: 'scoop' },
      { binary: 'C:\\laragon\\bin\\php\\php-8.3.10-Win32-vs16-x64\\php.exe', source: 'laragon' },
      { binary: 'C:\\laragon\\bin\\php\\php-8.1.2-nts-Win32-vc15-x64\\php.exe', source: 'laragon' },
      { binary: 'C:\\xampp\\php\\php.exe', source: 'xampp' },
    ]);
  });

  it("uses Scoop's folder from %SCOOP%, whatever the variable's case", () => {
    const files = ['D:\\scoop\\apps\\php\\current\\php.exe'];
    expect(phpRuntimeCandidates(search('win32', files, '', { scoop: 'D:\\scoop' }))).toEqual([
      { binary: 'D:\\scoop\\apps\\php\\current\\php.exe', source: 'scoop' },
    ]);
  });

  it("finds PATH, /usr/bin/php, the distro's versioned names and /usr/local/bin/php on Linux", () => {
    const files = [
      '/usr/bin/php',
      '/usr/bin/php8.2',
      '/usr/bin/php8.3',
      '/usr/bin/php-config8.3',
      '/usr/bin/phpdbg8.3',
      '/usr/bin/php83',
      '/usr/local/bin/php',
      '/opt/php/bin/php',
    ];
    expect(phpRuntimeCandidates(search('linux', files, '/opt/php/bin:/usr/bin:/bin'))).toEqual([
      { binary: '/opt/php/bin/php', source: 'path' },
      { binary: '/usr/bin/php', source: 'system' },
      { binary: '/usr/bin/php8.3', source: 'system' },
      { binary: '/usr/bin/php83', source: 'system' },
      { binary: '/usr/bin/php8.2', source: 'system' },
      { binary: '/usr/local/bin/php', source: 'system' },
    ]);
  });
});

describe('nodeRuntimeCandidates', () => {
  it('finds PATH, mise, nvm, fnm, Volta and Homebrew on macOS', () => {
    const files = [
      `${MAC_HOME}/.local/share/lerd/bin/node`,
      `${MAC_HOME}/.local/share/mise/installs/node/22.1.0/bin/node`,
      `${MAC_HOME}/.local/share/mise/installs/node/22/bin/node`,
      `${MAC_HOME}/.local/share/mise/installs/node/latest/bin/node`,
      `${MAC_HOME}/.nvm/versions/node/v20.11.0/bin/node`,
      `${MAC_HOME}/.nvm/versions/node/v18.19.1/bin/node`,
      `${MAC_HOME}/Library/Application Support/fnm/node-versions/v21.7.3/installation/bin/node`,
      `${MAC_HOME}/.volta/tools/image/node/20.12.2/bin/node`,
      '/opt/homebrew/bin/node',
      '/opt/homebrew/opt/node@20/bin/node',
    ];
    expect(
      nodeRuntimeCandidates(search('darwin', files, `${MAC_HOME}/.local/share/lerd/bin:/usr/bin`)),
    ).toEqual([
      { binary: `${MAC_HOME}/.local/share/lerd/bin/node`, source: 'path' },
      { binary: `${MAC_HOME}/.local/share/mise/installs/node/22.1.0/bin/node`, source: 'mise' },
      { binary: `${MAC_HOME}/.nvm/versions/node/v20.11.0/bin/node`, source: 'nvm' },
      { binary: `${MAC_HOME}/.nvm/versions/node/v18.19.1/bin/node`, source: 'nvm' },
      {
        binary: `${MAC_HOME}/Library/Application Support/fnm/node-versions/v21.7.3/installation/bin/node`,
        source: 'fnm',
      },
      { binary: `${MAC_HOME}/.volta/tools/image/node/20.12.2/bin/node`, source: 'volta' },
      { binary: '/opt/homebrew/bin/node', source: 'homebrew' },
      { binary: '/opt/homebrew/opt/node@20/bin/node', source: 'homebrew' },
    ]);
  });

  it("follows the managers' own variables: NVM_DIR, MISE_DATA_DIR, FNM_DIR, VOLTA_HOME", () => {
    const files = [
      '/data/nvm/versions/node/v20.11.0/bin/node',
      '/data/mise/installs/node/22.1.0/bin/node',
      '/data/fnm/node-versions/v21.7.3/installation/bin/node',
      '/data/volta/tools/image/node/20.12.2/bin/node',
    ];
    const env = {
      NVM_DIR: '/data/nvm',
      MISE_DATA_DIR: '/data/mise',
      FNM_DIR: '/data/fnm',
      VOLTA_HOME: '/data/volta',
    };
    expect(nodeRuntimeCandidates(search('linux', files, '', env)).map((c) => c.source)).toEqual([
      'mise',
      'nvm',
      'fnm',
      'volta',
    ]);
  });

  it('finds mise and fnm under XDG_DATA_HOME, and the system node, on Linux', () => {
    const files = [
      '/xdg/mise/installs/node/22.1.0/bin/node',
      '/xdg/fnm/node-versions/v21.7.3/installation/bin/node',
      '/usr/bin/node',
    ];
    expect(nodeRuntimeCandidates(search('linux', files, '/bin', { XDG_DATA_HOME: '/xdg' }))).toEqual([
      { binary: '/xdg/mise/installs/node/22.1.0/bin/node', source: 'mise' },
      { binary: '/xdg/fnm/node-versions/v21.7.3/installation/bin/node', source: 'fnm' },
      { binary: '/usr/bin/node', source: 'system' },
    ]);
  });

  it('finds PATH, %ProgramFiles%\\nodejs, nvm-windows, Volta and Scoop on Windows', () => {
    const files = [
      'C:\\tools\\node\\node.exe',
      'C:\\Program Files\\nodejs\\node.exe',
      `${WIN_HOME}\\AppData\\Roaming\\nvm\\v20.11.0\\node.exe`,
      `${WIN_HOME}\\AppData\\Roaming\\nvm\\v22.1.0\\node.exe`,
      `${WIN_HOME}\\AppData\\Local\\Volta\\tools\\image\\node\\20.12.2\\node.exe`,
      `${WIN_HOME}\\scoop\\apps\\nodejs-lts\\current\\node.exe`,
    ];
    const env = { ProgramFiles: 'C:\\Program Files' };
    expect(nodeRuntimeCandidates(search('win32', files, 'C:\\tools\\node;C:\\Windows', env))).toEqual([
      { binary: 'C:\\tools\\node\\node.exe', source: 'path' },
      { binary: 'C:\\Program Files\\nodejs\\node.exe', source: 'programFiles' },
      { binary: `${WIN_HOME}\\AppData\\Roaming\\nvm\\v22.1.0\\node.exe`, source: 'nvm' },
      { binary: `${WIN_HOME}\\AppData\\Roaming\\nvm\\v20.11.0\\node.exe`, source: 'nvm' },
      {
        binary: `${WIN_HOME}\\AppData\\Local\\Volta\\tools\\image\\node\\20.12.2\\node.exe`,
        source: 'volta',
      },
      { binary: `${WIN_HOME}\\scoop\\apps\\nodejs-lts\\current\\node.exe`, source: 'scoop' },
    ]);
  });

  it('tags a PATH entry that is a known install with its install, in PATH order', () => {
    const files = ['C:\\Program Files\\nodejs\\node.exe', 'C:\\tools\\node.exe'];
    const pathEnv = 'C:\\Program Files\\nodejs;C:\\tools';
    expect(nodeRuntimeCandidates(search('win32', files, pathEnv))).toEqual([
      { binary: 'C:\\Program Files\\nodejs\\node.exe', source: 'programFiles' },
      { binary: 'C:\\tools\\node.exe', source: 'path' },
    ]);
  });
});
