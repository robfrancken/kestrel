import path from 'node:path';

import { brand } from '@suite/brand';
import { app, BrowserWindow, ipcMain, MessageChannelMain } from 'electron';

import { CONNECT_CORE_CHANNEL, CORE_PORT_CHANNEL, WINDOW_PORT_MESSAGE } from '../shared/handshake';
import { startCoreProcess } from './core-process';
import { resolveDataDir } from './data-dir';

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

function createWindow(): BrowserWindow {
  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    title: brand.name,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
    // WP 1.8 adds the remaining 01 §7 navigation hardening: setWindowOpenHandler and blocking
    // will-navigate away from the app.
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  const devServerUrl = process.env['ELECTRON_RENDERER_URL'];
  if (!app.isPackaged && devServerUrl) {
    void mainWindow.loadURL(devServerUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }
  return mainWindow;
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

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  void app.whenReady().then(() => {
    const core = startCoreProcess(path.join(__dirname, 'core.js'), dataDir);
    ipcMain.on(CONNECT_CORE_CHANNEL, (event) => {
      const { port1, port2 } = new MessageChannelMain();
      core.postMessage({ type: WINDOW_PORT_MESSAGE }, [port1]);
      event.sender.postMessage(CORE_PORT_CHANNEL, null, [port2]);
    });
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}
