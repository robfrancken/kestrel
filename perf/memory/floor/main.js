/* eslint-disable @typescript-eslint/no-require-imports -- a CommonJS Electron entry, run as is */
// The Electron floor for PERF-2 (#62): the same Electron, window size and sandboxing as the app, with nothing of the
// app loaded. FLOOR_UTILITY picks what the utility process loads: none (no utility process), empty, or modules (the
// npm modules the core requires at start: better-sqlite3, pg, pg-cursor, mysql2, ssh2), or modules-worker (the same
// plus one idle worker thread, like a SQLite session), or only-<module> (sqlite, pg, mysql2, ssh2) alone. FLOOR_MAIN_MODULES=1 loads electron-updater in the main process.
const path = require('node:path');

const { app, BrowserWindow, utilityProcess } = require('electron');

const utilityKind = process.env.FLOOR_UTILITY ?? 'empty';

if (process.env.FLOOR_MAIN_MODULES === '1') {
  const { createRequire } = require('node:module');
  createRequire(path.resolve(__dirname, '../../../apps/desktop/package.json'))('electron-updater');
}

app.whenReady().then(() => {
  if (utilityKind !== 'none')
    utilityProcess.fork(path.join(__dirname, 'utility.js'), [utilityKind], { serviceName: 'floor-utility' });
  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 800,
    minHeight: 500,
    titleBarStyle: 'hiddenInset',
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window.once('ready-to-show', () => window.show());
  void window.loadFile(path.join(__dirname, 'index.html'));
});
