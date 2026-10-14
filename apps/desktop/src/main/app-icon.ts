import path from 'node:path';

// The app icon at run time. A packaged build carries its icon (the .icns, the .exe's icon, the Linux .desktop entry),
// but `pnpm dev` runs Electron's own binary, which shows Electron's icon. So the main process sets ours where the
// platform takes it from the app: the macOS Dock in dev; the window on Windows in dev and on Linux always (some
// window managers ignore the .desktop icon); and the About panel on Windows and Linux (macOS shows the app icon).

/** The PNG build/render-icons.mjs writes, relative to apps/desktop. */
export const ICON_SOURCE = 'build/icons/512x512.png';
/** Where packaged Windows and Linux builds keep it, in resources/ (electron-builder.config.mjs). */
export const ICON_RESOURCE = 'icon.png';

export interface AppIconInput {
  platform: NodeJS.Platform;
  isPackaged: boolean;
  /** The main bundle's folder: apps/desktop/out/main in a dev build. */
  mainDir: string;
  resourcesPath: string;
}

export interface AppIcon {
  /** The icon PNG. */
  path: string;
  /** Set it as the Dock icon (`app.dock.setIcon`). */
  dock: boolean;
  /** Give it to every window (`BrowserWindow({ icon })`). */
  window: boolean;
  /** Show it in the About panel (`app.setAboutPanelOptions({ iconPath })`). */
  aboutPanel: boolean;
}

export function appIcon({ platform, isPackaged, mainDir, resourcesPath }: AppIconInput): AppIcon {
  return {
    path: isPackaged
      ? path.join(resourcesPath, ICON_RESOURCE)
      : path.resolve(mainDir, '..', '..', ICON_SOURCE),
    dock: platform === 'darwin' && !isPackaged,
    window: platform === 'linux' || (platform === 'win32' && !isPackaged),
    aboutPanel: platform !== 'darwin',
  };
}
