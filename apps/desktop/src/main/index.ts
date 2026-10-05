import path from 'node:path';

import { brand } from '@suite/brand';
import { createCoreClient, electronPortTransport, type CoreClient } from '@suite/rpc';
import {
  app,
  BrowserWindow,
  ipcMain,
  MessageChannelMain,
  safeStorage,
  type MessagePortMain,
  type UtilityProcess,
} from 'electron';

import {
  CONNECT_CORE_CHANNEL,
  CORE_RESTARTED_CHANNEL,
  IPC,
  PRELOAD_ARG,
  TEST_SECRETS_MESSAGE,
  TEST_SECRETS_RESULT_MESSAGE,
} from '../shared/handshake';
import { forkCoreProcess } from './core-process';
import { createCoreSupervisor } from './core-supervisor';
import { resolveDataDir } from './data-dir';
import { showFatalScreen, type FatalScreen } from './fatal';
import { registerDialogIpc } from './dialogs';
import { onMessage, registerWindowIpc } from './ipc';
import { createMenuController } from './menu';
import { serveMainRpc, utilityProcessTransport } from './main-rpc';
import { createSecretService } from './secrets';
import * as check from '../shared/validate';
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

const logsDir = path.join(dataDir, 'logs');

function main(): void {
  let currentCore: UtilityProcess | null = null;
  let fatalScreen: FatalScreen | null = null;
  let testClipboard = '';
  let stopMainRpc: (() => void) | null = null;
  const secrets = createSecretService(safeStorage, process.platform);
  const supervisor = createCoreSupervisor<MessagePortMain>({
    fork: () =>
      forkCoreProcess(path.join(__dirname, 'core.js'), {
        dataDir,
        logLevel: 'info',
        mainLogFile: path.join(logsDir, 'main.log'),
      }),
    createChannel: () => new MessageChannelMain(),
    onStart(child) {
      currentCore = child as UtilityProcess;
      // Each core gets its own `main.*` server on its parent port; the previous one died with its core.
      stopMainRpc?.();
      stopMainRpc = serveMainRpc(utilityProcessTransport(currentCore), secrets);
    },
    onRestart() {
      fatalScreen?.close();
      fatalScreen = null;
      for (const id of windows.ids()) windows.byId(id)?.webContents.send(CORE_RESTARTED_CHANNEL);
    },
    onFatal(info) {
      fatalScreen = showFatalScreen({
        info,
        logsDir,
        onRestart: () => supervisor.restart(),
        ...(testBuild ? { writeClipboard: (text: string) => (testClipboard = text) } : {}),
      });
    },
  });

  /** One short-lived port for a call the main process makes itself (no window id). */
  async function callCore<T>(call: (client: CoreClient) => Promise<T>): Promise<T> {
    const port = supervisor.connectMain();
    if (!port) throw new Error('The core is not running.');
    const client = createCoreClient(electronPortTransport(port));
    try {
      return await call(client);
    } finally {
      client.close();
    }
  }

  const menus = createMenuController({ platform: process.platform, appName: brand.name });
  const deletedWorkspaces: string[] = [];
  const windows = createWindowManager({
    stateFile: path.join(dataDir, 'windows.json'),
    preloadPath: path.join(__dirname, '../preload/index.js'),
    preloadArguments: (windowId) => [
      `${PRELOAD_ARG.windowId}${windowId}`,
      `${PRELOAD_ARG.testBuild}${testBuild ? '1' : '0'}`,
      `${PRELOAD_ARG.appVersion}${app.getVersion()}`,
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
    onCreated(window, windowId) {
      window.setTitle(brand.name);
      menus.windowCreated(windowId, window);
      window.on('focus', () => menus.windowFocused(windowId, window));
      window.on('closed', () => menus.windowClosed(windowId));
    },
    onClosedByUser(windowId) {
      deletedWorkspaces.push(windowId);
      void callCore((client) => client.workspace.deleteWindow({ windowId })).catch(() => undefined);
    },
  });

  ipcMain.on(CONNECT_CORE_CHANNEL, (event) => {
    const owner = windows.windowFor(event.sender);
    if (owner) supervisor.connectWindow(event.sender, owner.id);
  });

  registerWindowIpc({
    windowFor: (contents) => windows.windowFor(contents),
    newWindow: (options) => windows.createWindow(options),
    isTestBuild: testBuild,
    crashCore: () => supervisor.crash(),
  });

  registerDialogIpc({ windowFor: (contents) => windows.windowFor(contents) });
  onMessage(
    { windowFor: (contents) => windows.windowFor(contents) },
    IPC.setMenuModel,
    ({ id, window }, model) => menus.setModel(id, window, check.menuModel(model)),
  );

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
      crashCore: () => supervisor.crash(),
      coreState: () => supervisor.state(),
      corePid: () => currentCore?.pid ?? -1,
      clipboardText: () => testClipboard,
      menuItem: (commandId, windowId) => {
        const item = menus.menuFor(windowId)?.getMenuItemById(commandId);
        return item
          ? { label: item.label, accelerator: item.accelerator ?? null, enabled: item.enabled }
          : null;
      },
      clickMenuItem: (commandId, windowId) => {
        menus.menuFor(windowId)?.getMenuItemById(commandId)?.click();
      },
      focusWindow: (windowId) => {
        const window = windows.byId(windowId);
        window?.focus();
        // A background app (as under Playwright) gets no OS focus event; send the one the OS would.
        window?.emit('focus');
      },
      menuBarAutoHide: (windowId) => windows.byId(windowId)?.isMenuBarAutoHide() ?? false,
      secretsRoundTrip: (plaintext) =>
        new Promise((resolve, reject) => {
          const core = currentCore;
          if (!core) return reject(new Error('The core is not running.'));
          const id = Math.random().toString(36).slice(2);
          const onMessage = (message: unknown): void => {
            const data = message as { type?: unknown; id?: unknown; error?: string } | null;
            if (data?.type !== TEST_SECRETS_RESULT_MESSAGE || data.id !== id) return;
            core.off('message', onMessage);
            if (data.error) reject(new Error(data.error));
            else resolve(data as never);
          };
          core.on('message', onMessage);
          core.postMessage({ type: TEST_SECRETS_MESSAGE, id, plaintext });
        }),
      coreDriverCount: () => callCore(async (client) => (await client.drivers.list()).length),
    });
  }

  // Quit: keep every window for restore, then let the core close its connections (at most 3 s).
  let coreStopped = false;
  app.on('before-quit', (event) => {
    windows.beginQuit();
    if (coreStopped) return;
    event.preventDefault();
    void supervisor.shutdown().finally(() => {
      coreStopped = true;
      app.quit();
    });
  });
  supervisor.start();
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
