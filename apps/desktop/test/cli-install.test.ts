import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { commandLineTool, isTemporaryLocation } from '../src/main/cli';
import { cliDirs, installCli, uninstallCli } from '../src/main/cli-install';

// CONN-10, macOS "Install Command-Line Tool…": a symlink to the bundled launcher in /usr/local/bin, or in
// ~/.local/bin when that isn't writable; uninstall removes it.

const isRoot = process.getuid?.() === 0;

describe.skipIf(process.platform === 'win32')('installing the command-line tool', () => {
  let root: string;
  let launcher: string;
  let system: string;
  let user: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'suite-cli-install-'));
    launcher = path.join(root, 'Acme.app', 'Contents', 'Resources', 'bin', 'acme');
    mkdirSync(path.dirname(launcher), { recursive: true });
    writeFileSync(launcher, '#!/bin/sh\n');
    system = path.join(root, 'usr-local-bin');
    mkdirSync(system);
    user = path.join(root, 'home', '.local', 'bin');
  });

  afterEach(() => {
    chmodSync(system, 0o755);
    rmSync(root, { recursive: true, force: true });
  });

  const options = () => ({ launcher, name: 'acme', dirs: [system, user] });

  it('looks in /usr/local/bin first, then ~/.local/bin', () => {
    expect(cliDirs('/Users/me')).toEqual(['/usr/local/bin', '/Users/me/.local/bin']);
  });

  it('links the launcher into the first folder', async () => {
    expect(await installCli(options())).toEqual({ path: path.join(system, 'acme'), fallback: false });
    expect(readlinkSync(path.join(system, 'acme'))).toBe(launcher);
  });

  it.skipIf(isRoot)(
    'falls back to ~/.local/bin, creating it, when /usr/local/bin is not writable',
    async () => {
      chmodSync(system, 0o555);
      expect(await installCli(options())).toEqual({ path: path.join(user, 'acme'), fallback: true });
      expect(readlinkSync(path.join(user, 'acme'))).toBe(launcher);
    },
  );

  it('falls back when /usr/local/bin does not exist (a new Mac)', async () => {
    rmSync(system, { recursive: true });
    expect(await installCli(options())).toEqual({ path: path.join(user, 'acme'), fallback: true });
    mkdirSync(system);
  });

  it('never replaces another tool’s link, such as a Homebrew command of the same name', async () => {
    const other = path.join(root, 'Cellar', 'acme');
    mkdirSync(path.dirname(other));
    writeFileSync(other, '#!/bin/sh\n');
    symlinkSync(other, path.join(system, 'acme'));
    await expect(installCli(options())).rejects.toThrow(path.join(system, 'acme'));
    expect(readlinkSync(path.join(system, 'acme'))).toBe(other);
  });

  it('replaces a dangling link', async () => {
    symlinkSync(path.join(root, 'gone'), path.join(system, 'acme'));
    await installCli(options());
    expect(readlinkSync(path.join(system, 'acme'))).toBe(launcher);
  });

  it('replaces an earlier link, such as one to a copy of the app that has moved', async () => {
    symlinkSync('/Applications/Old.app/Contents/Resources/bin/acme', path.join(system, 'acme'));
    await installCli(options());
    expect(readlinkSync(path.join(system, 'acme'))).toBe(launcher);
  });

  it('never overwrites a file that is not a link', async () => {
    writeFileSync(path.join(system, 'acme'), 'someone else’s tool');
    await expect(installCli(options())).rejects.toThrow(path.join(system, 'acme'));
    expect(lstatSync(path.join(system, 'acme')).isSymbolicLink()).toBe(false);
  });

  it.skipIf(isRoot)('fails when no folder is writable', async () => {
    chmodSync(system, 0o555);
    mkdirSync(path.dirname(user), { recursive: true });
    chmodSync(path.dirname(user), 0o555);
    try {
      await expect(installCli(options())).rejects.toThrow();
    } finally {
      chmodSync(path.dirname(user), 0o755);
    }
  });

  describe('uninstalling', () => {
    it('removes the links to this app’s launcher, or to any copy of the app, from every folder', async () => {
      symlinkSync(launcher, path.join(system, 'acme'));
      mkdirSync(user, { recursive: true });
      symlinkSync('/Volumes/Old/Acme.app/Contents/Resources/bin/acme', path.join(user, 'acme'));
      expect(await uninstallCli(options())).toEqual({
        removed: [path.join(system, 'acme'), path.join(user, 'acme')],
        failed: [],
      });
      expect(() => lstatSync(path.join(system, 'acme'))).toThrow();
    });

    it('leaves files and links that are not its own', async () => {
      writeFileSync(path.join(system, 'acme'), 'someone else’s tool');
      mkdirSync(user, { recursive: true });
      symlinkSync('/opt/other/bin/acme', path.join(user, 'acme'));
      expect(await uninstallCli(options())).toEqual({ removed: [], failed: [] });
      expect(lstatSync(path.join(user, 'acme')).isSymbolicLink()).toBe(true);
    });

    it.skipIf(isRoot)('reports a link it is not allowed to remove', async () => {
      symlinkSync(launcher, path.join(system, 'acme'));
      chmodSync(system, 0o555);
      expect(await uninstallCli(options())).toEqual({ removed: [], failed: [path.join(system, 'acme')] });
    });

    it('does nothing when the tool is not installed', async () => {
      expect(await uninstallCli(options())).toEqual({ removed: [], failed: [] });
    });
  });
});

describe.skipIf(process.platform === 'win32')(
  'the Install and Uninstall Command-Line Tool menu items',
  () => {
    let root: string;
    let launcher: string;
    let dirs: string[];
    const shown: { type: string; message: string; detail: string }[] = [];

    beforeEach(() => {
      root = mkdtempSync(path.join(tmpdir(), 'suite-cli-menu-'));
      launcher = path.join(root, 'Acme.app', 'Contents', 'Resources', 'bin', 'acme');
      mkdirSync(path.dirname(launcher), { recursive: true });
      writeFileSync(launcher, '#!/bin/sh\n');
      dirs = [path.join(root, 'missing-usr-local-bin'), path.join(root, 'home', '.local', 'bin')];
      shown.length = 0;
    });

    afterEach(() => rmSync(root, { recursive: true, force: true }));

    const tool = () =>
      commandLineTool({
        launcher,
        name: 'acme',
        dirs,
        show: (box) => {
          shown.push(box);
          return Promise.resolve();
        },
      })!;

    it('is offered only when the bundle has the launcher (a packaged Mac app)', () => {
      expect(tool().installLabel).toMatch(/Command-Line Tool/);
      expect(
        commandLineTool({
          launcher: path.join(root, 'nope'),
          name: 'acme',
          dirs,
          show: () => Promise.resolve(),
        }),
      ).toBeUndefined();
    });

    it('says where the command went, and to add ~/.local/bin to the PATH after a fallback', async () => {
      await tool().install();
      expect(shown).toHaveLength(1);
      expect(shown[0]).toMatchObject({ type: 'info' });
      expect(shown[0]?.detail).toContain(path.join(dirs[1]!, 'acme'));
      expect(shown[0]?.detail).toContain('PATH');
    });

    it('says what it removed, or that nothing was installed', async () => {
      await tool().install();
      await tool().uninstall();
      expect(shown[1]?.detail).toContain(path.join(dirs[1]!, 'acme'));
      await tool().uninstall();
      expect(shown[2]).toMatchObject({ type: 'info' });
      expect(shown[2]?.detail).not.toContain(path.join(dirs[1]!, 'acme'));
    });

    it.each([
      ['/Volumes/Acme 1.0/Acme.app/Contents/Resources/bin/acme', true],
      ['/private/var/folders/x/T/AppTranslocation/1234-ABCD/d/Acme.app/Contents/Resources/bin/acme', true],
      ['/Applications/Acme.app/Contents/Resources/bin/acme', false],
      ['/Users/me/Applications/Acme.app/Contents/Resources/bin/acme', false],
    ])('knows a disk image or a translocated copy goes away: %s → %s', (launcherPath, temporary) => {
      expect(isTemporaryLocation(launcherPath)).toBe(temporary);
    });

    it('refuses to link to a copy that goes away, and says to move the app to Applications first', async () => {
      const tool = commandLineTool({
        launcher,
        name: 'acme',
        dirs,
        show: (box) => {
          shown.push(box);
          return Promise.resolve();
        },
        isTemporary: () => true,
      })!;
      await tool.install();
      expect(shown[0]).toMatchObject({ type: 'error' });
      expect(shown[0]?.detail).toMatch(/Applications/);
      expect(() => lstatSync(path.join(dirs[1]!, 'acme'))).toThrow();
    });

    it('shows the error when it cannot install', async () => {
      writeFileSync(path.join(root, 'home'), 'a file where a folder should be');
      await tool().install();
      expect(shown[0]).toMatchObject({ type: 'error' });
    });
  },
);
