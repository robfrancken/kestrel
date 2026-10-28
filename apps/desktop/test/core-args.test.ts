import path from 'node:path';

import type { McpLauncher } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { appDirsOf, coreArgs, coreForkOptions, parseCoreArgs } from '../src/main/core-args';

describe('core arguments', () => {
  it('round-trips the paths and the log level the core is forked with', () => {
    const appDirs = [path.resolve('/app/resources'), path.resolve('/app/bin')];
    const argv = coreArgs({
      dataDir: '/data/x',
      logLevel: 'debug',
      mainLogFile: '/data/x/logs/main.log',
      appDirs,
    });
    expect(parseCoreArgs(['node', 'core.js', ...argv], {})).toEqual({
      dataDir: path.resolve('/data/x'),
      logLevel: 'debug',
      mainLogFile: path.resolve('/data/x/logs/main.log'),
      appDirs,
      mcpLauncher: null,
    });
  });

  // WP 5.18 plan §3.6: main works the launcher out once and the core builds the setup snippets from it.
  it('round-trips the MCP launcher, quotes and spaces included', () => {
    const mcpLauncher: McpLauncher = {
      command: '/home/dev/Apps/App 1.0.AppImage',
      args: ['-e', 'require("x")', '--', '--data-dir', "/home/zoë o'brien/.config/app $x"],
      env: { ELECTRON_RUN_AS_NODE: '1' },
      temporary: false,
    };
    const argv = coreArgs({
      dataDir: '/data/x',
      logLevel: 'info',
      mainLogFile: '/data/x/logs/main.log',
      appDirs: [],
      mcpLauncher,
    });
    expect(argv.filter((arg) => arg.startsWith('--mcp-launcher='))).toHaveLength(1);
    expect(parseCoreArgs(argv, {}).mcpLauncher).toEqual(mcpLauncher);
  });

  it('ignores an MCP launcher that is not one', () => {
    const bad = (value: unknown) =>
      `--mcp-launcher=${Buffer.from(JSON.stringify(value)).toString('base64url')}`;
    for (const arg of [
      '--mcp-launcher=not-base64-json',
      bad({ command: '' }),
      bad({ command: 'x', args: [] }),
    ])
      expect(parseCoreArgs([arg], {}).mcpLauncher, arg).toBeNull();
  });

  it('keeps only absolute app folders', () => {
    expect(parseCoreArgs(['--app-dir=relative/dir', '--app-dir='], {}).appDirs).toEqual([]);
  });

  it('falls back to SUITE_DATA_DIR and info, and ignores an unknown level', () => {
    expect(parseCoreArgs(['--log-level=loud'], { SUITE_DATA_DIR: '/env/dir' })).toEqual({
      dataDir: path.resolve('/env/dir'),
      logLevel: 'info',
      mainLogFile: null,
      appDirs: [],
      mcpLauncher: null,
    });
  });
});

describe('coreForkOptions', () => {
  it('passes the data folder and the app version (read by app.info) in the core’s environment', () => {
    const options = coreForkOptions({ dataDir: '/data/x', appVersion: '1.2.3', env: { PATH: '/bin' } });
    expect(options.env).toEqual({
      PATH: '/bin',
      SUITE_DATA_DIR: '/data/x',
      SUITE_APP_VERSION: '1.2.3',
      UV_THREADPOOL_SIZE: '16',
    });
    expect(options).toMatchObject({ serviceName: 'suite-core', stdio: 'inherit' });
  });

  it('overrides an inherited SUITE_APP_VERSION with the running app’s version', () => {
    const options = coreForkOptions({
      dataDir: '/d',
      appVersion: '2.0.0',
      env: { SUITE_APP_VERSION: 'stale' },
    });
    expect(options.env['SUITE_APP_VERSION']).toBe('2.0.0');
  });

  it('gives the core 16 libuv threads, as DuckDB holds one per running query, unless the environment sets its own', () => {
    expect(coreForkOptions({ dataDir: '/d', appVersion: '1', env: {} }).env['UV_THREADPOOL_SIZE']).toBe('16');
    const own = coreForkOptions({ dataDir: '/d', appVersion: '1', env: { UV_THREADPOOL_SIZE: '8' } });
    expect(own.env['UV_THREADPOOL_SIZE']).toBe('8');
  });
});

describe('the install folders SQL files stay out of', () => {
  it('refuses the whole .app on macOS, so Contents/Frameworks and Info.plist are covered', () => {
    expect(
      appDirsOf({
        platform: 'darwin',
        execPath: '/Applications/App.app/Contents/MacOS/App',
        resourcesPath: '/Applications/App.app/Contents/Resources',
      }),
    ).toEqual(['/Applications/App.app/Contents/Resources', path.resolve('/Applications/App.app')]);
  });

  it("refuses the executable's folder and the resources folder elsewhere", () => {
    const execPath = path.resolve('/opt/app/app');
    const resourcesPath = path.resolve('/opt/app/resources');
    for (const platform of ['linux', 'win32'] as const)
      expect(appDirsOf({ platform, execPath, resourcesPath })).toEqual([
        resourcesPath,
        path.resolve('/opt/app'),
      ]);
  });
});
