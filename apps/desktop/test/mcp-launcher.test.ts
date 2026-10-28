import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

import { brand } from '@suite/brand';
import { McpLauncherSchema } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import {
  APPIMAGE_LOADER,
  MCP_SCRIPT,
  mcpLauncher,
  mcpScript,
  type McpLauncherFacts,
} from '../src/main/mcp-launcher';

// WP 5.18 plan §3.6 (MCP-7): how an agent's client starts suite-mcp, per OS and install.

const exe = brand.executableName;
const ENV = { ELECTRON_RUN_AS_NODE: '1' };

const mac = (app: string): McpLauncherFacts => ({
  platform: 'darwin',
  execPath: `${app}/Contents/MacOS/${brand.name}`,
  resourcesPath: `${app}/Contents/Resources`,
  isPackaged: true,
  appPath: `${app}/Contents/Resources/app.asar`,
  appImage: null,
  appDir: null,
  dataDir: `/Users/zoë/Library/Application Support/${brand.dataFolder}`,
  usrBinTarget: null,
});

const windows = (install: string): McpLauncherFacts => ({
  platform: 'win32',
  execPath: `${install}\\${exe}.exe`,
  resourcesPath: `${install}\\resources`,
  isPackaged: true,
  appPath: `${install}\\resources\\app.asar`,
  appImage: null,
  appDir: null,
  dataDir: `C:\\Users\\Zoë O'Brien\\AppData\\Roaming\\${brand.dataFolder}`,
  usrBinTarget: null,
});

const opt = `/opt/${brand.name}`;
const linux = (extra: Partial<McpLauncherFacts> = {}): McpLauncherFacts => ({
  platform: 'linux',
  execPath: `${opt}/${exe}`,
  resourcesPath: `${opt}/resources`,
  isPackaged: true,
  appPath: `${opt}/resources/app.asar`,
  appImage: null,
  appDir: null,
  dataDir: `/home/dev/.config/${brand.dataFolder}`,
  usrBinTarget: null,
  ...extra,
});

describe('mcpLauncher', () => {
  it('macOS: the bundle’s binary runs the script in Resources, with the data folder', () => {
    const app = `/Applications/${brand.name}.app`;
    const facts = mac(app);
    expect(mcpLauncher(facts)).toEqual({
      command: facts.execPath,
      args: [`${app}/Contents/Resources/mcp/${MCP_SCRIPT}`, '--data-dir', facts.dataDir],
      env: ENV,
      temporary: false,
    });
    expect(MCP_SCRIPT).toBe(`${exe}-mcp.js`);
  });

  it('macOS: a disk image or App Translocation is temporary', () => {
    expect(mcpLauncher(mac(`/Volumes/${brand.name}/${brand.name}.app`)).temporary).toBe(true);
    expect(
      mcpLauncher(mac(`/private/var/folders/x/AppTranslocation/ABC/d/${brand.name}.app`)).temporary,
    ).toBe(true);
  });

  it('Windows: the full path of the installed binary, per user or per machine', () => {
    for (const install of [
      `C:\\Users\\Zoë O'Brien\\AppData\\Local\\Programs\\${brand.name}`,
      `C:\\Program Files\\${brand.name}`,
    ]) {
      const facts = windows(install);
      expect(mcpLauncher(facts)).toEqual({
        command: `${install}\\${exe}.exe`,
        args: [`${install}\\resources\\mcp\\${MCP_SCRIPT}`, '--data-dir', facts.dataDir],
        env: ENV,
        temporary: false,
      });
    }
  });

  it('Linux deb and rpm: /usr/bin/<exe> only when it resolves to the binary', () => {
    const script = `${opt}/resources/mcp/${MCP_SCRIPT}`;
    expect(mcpLauncher(linux({ usrBinTarget: `${opt}/${exe}` }))).toMatchObject({
      command: `/usr/bin/${exe}`,
      args: [script, '--data-dir', `/home/dev/.config/${brand.dataFolder}`],
    });
    expect(mcpLauncher(linux({ usrBinTarget: '/usr/lib/other/app' })).command).toBe(`${opt}/${exe}`);
    expect(mcpLauncher(linux()).command).toBe(`${opt}/${exe}`);
  });

  it('Linux AppImage: the image file, whose loader finds the script from the binary', () => {
    const facts = linux({
      execPath: `/tmp/.mount_${exe}AbC/${exe}`,
      resourcesPath: `/tmp/.mount_${exe}AbC/resources`,
      appImage: `/home/dev/Apps/${brand.name}.AppImage`,
      appDir: `/tmp/.mount_${exe}AbC`,
    });
    expect(mcpLauncher(facts)).toEqual({
      command: `/home/dev/Apps/${brand.name}.AppImage`,
      args: ['-e', APPIMAGE_LOADER, '--', '--data-dir', facts.dataDir],
      env: ENV,
      temporary: false,
    });
  });

  // Review of #434, item 3: $APPIMAGE is only an environment variable, which a deb install inherits when an AppImage
  // started it. The runtime also sets $APPDIR, its mount, and the binary running is inside it only in the AppImage.
  it('Linux: $APPIMAGE counts only when $APPDIR is set and holds the running binary', () => {
    const image = `/home/dev/Apps/${brand.name}.AppImage`;
    const direct = [
      `${opt}/resources/mcp/${MCP_SCRIPT}`,
      '--data-dir',
      `/home/dev/.config/${brand.dataFolder}`,
    ];
    expect(mcpLauncher(linux({ appImage: image })).args).toEqual(direct);
    expect(mcpLauncher(linux({ appImage: image, appDir: `/tmp/.mount_${exe}AbC` })).args).toEqual(direct);
    // A folder whose name only starts like the binary's.
    expect(mcpLauncher(linux({ appImage: image, appDir: `${opt}-old` })).args).toEqual(direct);
    expect(mcpLauncher(linux({ appImage: image, appDir: opt })).command).toBe(image);
  });

  it('development: Electron from node_modules runs the script built into out/mcp', () => {
    const facts: McpLauncherFacts = {
      platform: 'darwin',
      execPath: '/work/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron',
      resourcesPath: '/work/node_modules/electron/dist/Electron.app/Contents/Resources',
      isPackaged: false,
      appPath: '/work/apps/desktop',
      appImage: '/ignored/when/unpackaged.AppImage',
      appDir: '/work/node_modules/electron/dist',
      dataDir: '/work/.suite-dev',
      usrBinTarget: null,
    };
    expect(mcpScript(facts)).toBe(`/work/apps/desktop/out/mcp/${MCP_SCRIPT}`);
    expect(mcpLauncher(facts)).toEqual({
      command: facts.execPath,
      args: [`/work/apps/desktop/out/mcp/${MCP_SCRIPT}`, '--data-dir', '/work/.suite-dev'],
      env: ENV,
      temporary: false,
    });
  });

  it('fits the contract’s launcher', () => {
    for (const facts of [
      mac('/Applications/A.app'),
      windows('C:\\A'),
      linux(),
      linux({ appImage: '/a.AppImage', appDir: opt }),
    ])
      expect(McpLauncherSchema.safeParse(mcpLauncher(facts)).success).toBe(true);
  });
});

describe('the AppImage loader', () => {
  let mount: string | null = null;
  afterEach(() => {
    if (mount) rmSync(mount, { recursive: true, force: true });
    mount = null;
  });

  it('loads the script next to the mounted binary, with the script where argv puts one', () => {
    mount = mkdtempSync(path.join(tmpdir(), '.mount_'));
    const script = path.join(mount, 'resources', 'mcp', MCP_SCRIPT);
    mkdirSync(path.dirname(script), { recursive: true });
    writeFileSync(script, 'module.exports = "loaded";');
    const binary = path.join(mount, exe);
    const fakeProcess = { execPath: binary, argv: [binary, '--data-dir', '/d'] };
    const realRequire = createRequire(import.meta.url);
    const loaded: string[] = [];
    const require = (id: string): unknown => {
      const module: unknown = realRequire(id);
      if (module === 'loaded') loaded.push(id);
      return module;
    };
    runInNewContext(APPIMAGE_LOADER, { require, process: fakeProcess });
    expect(loaded).toEqual([script]);
    expect(fakeProcess.argv).toEqual([binary, script, '--data-dir', '/d']);
  });
});
