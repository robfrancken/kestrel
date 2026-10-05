import path from 'node:path';

import { brand } from '@suite/brand';
import { createCoreClient, electronPortTransport, type CoreClient } from '@suite/rpc';
import { app, BrowserWindow, ipcMain, MessageChannelMain } from 'electron';

import { CONNECT_CORE_CHANNEL, CORE_PORT_CHANNEL, WINDOW_PORT_MESSAGE } from '../shared/handshake';
import { startCoreProcess } from './core-process';
import { resolveDataDir } from './data-dir';
import { installTestHooks, isTestBuild } from './test-hooks';
import { createWindowManager } from './windows';

// The product's name and user-data folder come from @suite/brand (suite foundation design §3.1).
app.setName(brand.name);
const dataDir = resolveDataDir({
  env: process.env,
  isPackaged: app.isPackaged,
  appPath: app.getAppPath(),
  defaultUserData: path.join(app.getPath('appData'), brand.dataFolder),
});
// Must happen before the single-instance lock, which lives in the user-data folder.
app.setPath('userData', dataDir);
const testBuild = isTestBuild();

function main(): void {
  const core = startCoreProcess(path.join(__dirname, 'core.js'), dataDir);

  /** One short-lived window port for a call the main process makes itself (no window id). */
  async function callCore<T>(call: (client: CoreClient) => Promise<T>): Promise<T> {
    const { port1, port2 } = new MessageChannelMain();
    core.postMessage({ type: WINDOW_PORT_MESSAGE, windowId: null }, [port1]);
    const client = createCoreClient(electronPortTransport(port2));
    try {
      return await call(client);
    } finally {
      client.close();
    }
  }

  const deletedWorkspaces: string[] = [];
  const windows = createWindowManager({
    stateFile: path.join(dataDir, 'windows.json'),
    preloadPath: path.join(__dirname, '../preload/index.js'),
    preloadArguments: (windowId) => [
      `--suite-window-id=${windowId}`,
      `--suite-test=${testBuild ? '1' : '0'}`,
    ],
    async load(window, query) {
      const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
      if (!app.isPackaged && devServerUrl) {
        const url = new URL(devServerUrl);
        for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
        await window.loadURL(url.toString());
      } else {
        await window.loadFile(path.join(__dirname, '../renderer/index.html'), { query });
      }
    },
    onCreated(window) {
      window.setTitle(brand.name);
    },
    onClosedByUser(windowId) {
      deletedWorkspaces.push(windowId);
      void callCore((client) => client.workspace.deleteWindow({ windowId })).catch(() => undefined);
    },
  });

  ipcMain.on(CONNECT_CORE_CHANNEL, (event) => {
    const owner = windows.windowFor(event.sender);
    const { port1, port2 } = new MessageChannelMain();
    core.postMessage({ type: WINDOW_PORT_MESSAGE, windowId: owner?.id ?? null }, [port1]);
    event.sender.postMessage(CORE_PORT_CHANNEL, null, [port2]);
  });

  if (testBuild) {
    installTestHooks({
      windowIds: () => windows.ids(),
      newWindow: (options) => {
        const window = windows.createWindow(options);
        return windows.windowFor(window.webContents)?.id ?? '';
      },
      closeWindow: (windowId) => windows.byId(windowId)?.close(),
      windowUrl: (windowId) => windows.byId(windowId)?.webContents.getURL() ?? '',
      deletedWorkspaces: () => [...deletedWorkspaces],
    });
  }

  app.on('before-quit', () => windows.beginQuit());
  windows.restoreWindows();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) windows.createWindow();
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [existing] = BrowserWindow.getAllWindows();
    if (existing) {
      if (existing.isMinimized()) existing.restore();
      existing.focus();
    }
  });

  // macOS keeps the app running with no windows; `activate` reopens one.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  void app.whenReady().then(main);
}
