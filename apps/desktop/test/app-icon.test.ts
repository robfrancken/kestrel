import { existsSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { appIcon, ICON_RESOURCE, ICON_SOURCE } from '../src/main/app-icon';

// The main bundle lives in out/main, next to which the dev build finds build/icons.
const mainDir = path.resolve(__dirname, '../out/main');
const resourcesPath = path.resolve('/Applications/Acme Tools.app/Contents/Resources');

describe('appIcon', () => {
  it('loads the rendered PNG from build/icons in a dev build, and the file is there', () => {
    const icon = appIcon({ platform: 'darwin', isPackaged: false, mainDir, resourcesPath });
    expect(icon.path).toBe(path.resolve(__dirname, '..', ICON_SOURCE));
    expect(existsSync(icon.path)).toBe(true);
  });

  it('loads resources/icon.png in a packaged build', () => {
    const icon = appIcon({ platform: 'linux', isPackaged: true, mainDir, resourcesPath });
    expect(icon.path).toBe(path.join(resourcesPath, ICON_RESOURCE));
  });

  it('macOS: sets the Dock icon in dev only; the bundle icon does the rest', () => {
    expect(appIcon({ platform: 'darwin', isPackaged: false, mainDir, resourcesPath })).toMatchObject({
      dock: true,
      window: false,
      aboutPanel: false,
    });
    expect(appIcon({ platform: 'darwin', isPackaged: true, mainDir, resourcesPath })).toMatchObject({
      dock: false,
      window: false,
      aboutPanel: false,
    });
  });

  it('Windows: sets the window icon in dev (the .exe carries it when packaged) and the About panel icon', () => {
    expect(appIcon({ platform: 'win32', isPackaged: false, mainDir, resourcesPath })).toMatchObject({
      dock: false,
      window: true,
      aboutPanel: true,
    });
    expect(appIcon({ platform: 'win32', isPackaged: true, mainDir, resourcesPath })).toMatchObject({
      window: false,
      aboutPanel: true,
    });
  });

  it('Linux: sets the window icon even when packaged (some window managers ignore the .desktop icon)', () => {
    for (const isPackaged of [false, true])
      expect(appIcon({ platform: 'linux', isPackaged, mainDir, resourcesPath })).toMatchObject({
        dock: false,
        window: true,
        aboutPanel: true,
      });
  });
});
