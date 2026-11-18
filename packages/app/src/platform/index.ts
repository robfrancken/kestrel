import type { MenuModel, OpenRequest, PreloadApi } from '@suite/contracts';

import type { PlatformService } from '../shell/types';

// The PlatformService (spec 02 §9.3): the preload API under Electron (spec 02 §10), browser equivalents in mock
// mode. The shell also uses the window, menu and lifecycle parts, which features reach through commands instead.

export interface ShellPlatform extends PlatformService {
  windowId: string;
  setAccent(color: string | null): void;
  setBackground(color: string): void;
  setTitle(title: string): void;
  newWindow(opts?: { connectionId?: string }): void;
  /** Closes the window; under Electron, main's close guard takes it as the page's answer (hunt 5 F11, F12). */
  closeWindow(): void;
  setMenuModel(model: MenuModel): void;
  onMenuCommand(cb: (commandId: string, args?: unknown) => void): () => void;
  onOpenRequest(cb: (req: OpenRequest) => void): () => void;
  onCoreRestart(cb: () => void): () => void;
}

function browserPlatform(): Platform {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  return /Mac/.test(ua) ? 'darwin' : /Win/.test(ua) ? 'win32' : 'linux';
}
type Platform = 'darwin' | 'win32' | 'linux';
const nothing = (): (() => void) => () => undefined;

/** The renderer's Clipboard API, in both modes. Under Electron, main allows `clipboard-read` and
 *  `clipboard-sanitized-write` from the app's own windows. */
const clipboard: PlatformService['clipboard'] = {
  readText: () => navigator.clipboard.readText(),
  writeText: (text) => navigator.clipboard.writeText(text),
  writeImage: (png) => navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]),
};

/** Browser mode, or a window without a preload: no native dialogs, menus or windows. */
export function createBrowserPlatform(windowId = 'browser'): ShellPlatform {
  return {
    platform: browserPlatform(),
    isElectron: false,
    windowId,
    // A browser can't hand out file paths; features show their own fallback when these return null.
    openFile: () => Promise.resolve(null),
    saveFile: () => Promise.resolve(null),
    openDirectory: () => Promise.resolve(null),
    openExternal: (url) => {
      window.open(url, '_blank', 'noopener,noreferrer');
      return Promise.resolve();
    },
    showItemInFolder: () => undefined,
    clipboard,
    setAccent: () => undefined,
    setBackground: () => undefined,
    setTitle: (title) => {
      document.title = title;
    },
    newWindow: () => {
      window.open(window.location.href, '_blank');
    },
    closeWindow: () => window.close(),
    setMenuModel: () => undefined,
    onMenuCommand: nothing,
    onOpenRequest: nothing,
    onCoreRestart: nothing,
  };
}

/** Electron: everything goes through `window.suite` (spec 02 §10). */
export function createElectronPlatform(api: PreloadApi): ShellPlatform {
  return {
    platform: api.platform,
    isElectron: true,
    windowId: api.windowId,
    openFile: (opts) => api.dialogs.openFile(opts),
    saveFile: (opts) => api.dialogs.saveFile(opts),
    openDirectory: (opts) => api.dialogs.openDirectory(opts),
    openExternal: (url) => api.shell.openExternal(url),
    showItemInFolder: (path) => api.shell.showItemInFolder(path),
    clipboard,
    setAccent: (color) => api.window.setAccent(color),
    setBackground: (color) => api.window.setBackground(color),
    setTitle: (title) => api.window.setTitle(title),
    newWindow: (opts) => api.window.newWindow(opts),
    closeWindow: () => api.window.close(),
    setMenuModel: (model) => api.menu.setModel(model),
    onMenuCommand: (cb) => api.menu.onCommand(cb),
    onOpenRequest: (cb) => api.window.onOpenRequest(cb),
    onCoreRestart: (cb) => api.onCoreRestart(cb),
  };
}
