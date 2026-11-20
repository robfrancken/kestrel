import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { OpenRequest } from '@suite/contracts';
import { installRecorder } from '@suite/egress/testing';
import { createCoreClient, electronPortTransport, type CoreClient } from '@suite/rpc';
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  ipcMain,
  MessageChannelMain,
  nativeImage,
  Notification,
  safeStorage,
  session,
  WebContentsView,
  type MessagePortMain,
  type UtilityProcess,
} from 'electron';

import {
  CLOSE_WINDOW_COMMAND,
  CONNECT_CORE_CHANNEL,
  CORE_RESTARTED_CHANNEL,
  IPC,
  PRELOAD_ARG,
  TEST_QUERY_TIMINGS_MESSAGE,
  TEST_QUERY_TIMINGS_RESULT_MESSAGE,
  TEST_SECRETS_MESSAGE,
  TEST_SECRETS_RESULT_MESSAGE,
} from '../shared/handshake';
import * as check from '../shared/validate';
import { appIcon } from './app-icon';
import { commandLineTool } from './cli';
import { cliDirs } from './cli-install';
import { createCloseGuard } from './close-guard';
import { createCommandConfirmer, type ConfirmerDeps } from './confirm-command';
import { createPluginConfirmer } from './confirm-plugin';
import { createProgramConfirmer } from './confirm-program';
import { createSecretCopier } from './copy-secret';
import { testRegistryOf } from './core-args';
import { forkCoreProcess } from './core-process';
import { createCoreSupervisor } from './core-supervisor';
import { resolveDataDir } from './data-dir';
import { registerDialogIpc } from './dialogs';
import { createFileGrants, osOpenGrants } from './file-grants';
import { readUpdateHosts, startMainEgress, UPDATER_PARTITION, UPDATER_SESSION_OPTIONS } from './egress';
import { showFatalScreen, type FatalScreen } from './fatal';
import { onMessage, registerWindowIpc } from './ipc';
import { createLanguageFollower, type LanguageFollower } from './language';
import { createLogLevelFile, startLogLevel } from './log-level';
import { createMainLogger } from './logging';
import { serveMainRpc, utilityProcessTransport } from './main-rpc';
import { mcpLauncher, mcpScript, type McpLauncherFacts } from './mcp-launcher';
import { createMenuController } from './menu';
import { createNotifier, type Notifier } from './notifications';
import { createOpenRequestRouter, parseOpenRequests, protocolRegistration } from './open-requests';
import { createReviewWindows } from './review-window';
import { createSecretService } from './secrets';
import { enableSandbox, hardenWebContents } from './security';
import { devToolsAllowed } from './security-policy';
import { followSetting, type SettingFollower } from './setting-follower';
import { mainLanguages, setLanguage, t } from './strings';
import { focusTestWindow, installTestHooks, isTestBuild, raiseWindow, readWindowMode } from './test-hooks';
import { currentInstallKind, initUpdater } from './updater';
import { createWindowManager } from './windows';

// The main process (spec 01 §2.1): windows, the core supervisor, the secret service, menus, dialogs, open requests
// and security hardening. It never runs SQL.

// The product's name and user-data folder come from @suite/brand (suite foundation design §3.1).
app.setName(brand.name);
const dataDir = resolveDataDir({
  env: process.env,
  isPackaged: app.isPackaged,
  appPath: app.getAppPath(),
  defaultUserData: path.join(app.getPath('appData'), brand.dataFolder),
});
// Must happen before the single-instance lock, which lives in the user-data folder: one instance per data folder.
app.setPath('userData', dataDir);
const testBuild = isTestBuild();
// Test builds hide their windows unless SUITE_TEST_WINDOWS says otherwise (test-hooks.ts); a normal run shows them.
const windowMode = readWindowMode();
// macOS: a test run that hides its windows, or never focuses them, has no Dock icon and never becomes the active app.
if (process.platform === 'darwin' && windowMode !== 'shown') app.setActivationPolicy('accessory');
const logsDir = path.join(dataDir, 'logs');
// privacy.logLevel, as main last saw it (log-level.ts): main's logger and each fork of the core use it.
const logLevelFile = createLogLevelFile(path.join(dataDir, 'log-level'), {
  warn: (message, fields) => log.warn(message, fields),
});
const log = createMainLogger({ logsDir, level: startLogLevel(logLevelFile, process.env) });
enableSandbox();
const icon = appIcon({
  platform: process.platform,
  isPackaged: app.isPackaged,
  mainDir: __dirname,
  resourcesPath: process.resourcesPath,
});
/** Every window's icon, where the platform takes it from the window. */
const windowIcon = icon.window ? { icon: icon.path } : {};

/** Where `/usr/bin/<exe>` leads (the deb and rpm link it to the binary), or null. */
function usrBinTarget(): string | null {
  try {
    return realpathSync(`/usr/bin/${brand.executableName}`);
  } catch {
    return null;
  }
}

/**
 * WP 5.18 plan §3.6: how an agent's client starts suite-mcp on this computer, worked out once and handed to every core
 * the supervisor starts. None when this build has no bundle (a development checkout before `pnpm build`).
 */
const mcpFacts: McpLauncherFacts = {
  platform: process.platform,
  execPath: process.execPath,
  resourcesPath: process.resourcesPath,
  isPackaged: app.isPackaged,
  appPath: app.getAppPath(),
  appImage: process.env['APPIMAGE'] ?? null,
  appDir: process.env['APPDIR'] ?? null,
  dataDir,
  usrBinTarget: process.platform === 'linux' ? usrBinTarget() : null,
};
const coreMcpLauncher = existsSync(mcpScript(mcpFacts)) ? mcpLauncher(mcpFacts) : null;

/** The SQL files the user chose, granted to each core as it starts (ROB-89). */
const fileGrants = createFileGrants();
/** Open requests that arrive before the windows exist (macOS `open-file` at launch). */
let routeOpenRequest: ((request: OpenRequest) => void) | null = null;
const earlyOpenRequests: OpenRequest[] = [];
/** Requests go out in the order they came; a .sql or database file waits for its grant, so the window can read it. */
let opening = Promise.resolve();
const openRequest = (request: OpenRequest): void => {
  log.info('Open request', {
    kind: request.kind,
    target: request.kind === 'url' ? request.url : request.path,
  });
  opening = opening
    .then(async () => {
      if (request.kind === 'file')
        for (const { access, paths } of osOpenGrants([request.path])) await fileGrants.grant(access, paths);
      if (routeOpenRequest) routeOpenRequest(request);
      else earlyOpenRequests.push(request);
    })
    // One request that fails to route must not hold up the ones after it.
    .catch((error: unknown) =>
      log.warn('Open request failed', {
        kind: request.kind,
        error: error instanceof Error ? error.name : typeof error,
      }),
    );
};

function main(): void {
  let currentCore: UtilityProcess | null = null;
  let fatalScreen: FatalScreen | null = null;
  let testClipboard = '';
  let stopMainRpc: (() => void) | null = null;
  const secrets = createSecretService(safeStorage, process.platform);
  // Every request the main process's sessions make is judged by its egress gate (suite principles §3.2, §3.3).
  // Test builds can list loopback too and record every destination into a file, for the Network e2e.
  const listedLoopback = testBuild && process.env['SUITE_EGRESS_LOOPBACK'] === 'listed';
  const egressRecord = testBuild ? process.env['SUITE_EGRESS_RECORD'] : undefined;
  if (egressRecord) installRecorder({ file: egressRecord, loopback: listedLoopback });
  // Read once: a Flatpak or an AUR install gets no update host and never loads the updater.
  const installKind = currentInstallKind();
  const egress = startMainEgress({
    dataDir,
    updateHosts: readUpdateHosts(process.resourcesPath, installKind),
    log,
    loopback: listedLoopback ? 'listed' : 'exempt',
    dev: !app.isPackaged,
    sessions: {
      default: session.defaultSession,
      updater: session.fromPartition(UPDATER_PARTITION, UPDATER_SESSION_OPTIONS),
    },
  });
  // The app icon where the platform takes it from the running app rather than the bundle (app-icon.ts).
  if (icon.dock) app.dock?.setIcon(icon.path);
  // On Linux the About panel shows only what is set here.
  if (icon.aboutPanel)
    app.setAboutPanelOptions({
      applicationName: brand.name,
      applicationVersion: app.getVersion(),
      iconPath: icon.path,
    });
  // OS notifications for finished jobs (suite principles §7); started once the core and the windows are up.
  let notifier: Notifier | null = null;
  // The main process's own text follows the interface language (WP 5.22); started with the core.
  let language: LanguageFollower | null = null;
  // privacy.logLevel, saved for the next start (log-level.ts); started with the core.
  let logLevel: SettingFollower | null = null;
  // Database 1.x amendment 2 and ROB-121: the native boxes that approve a new or changed pre-connect command, or a
  // configured program, on the asking window, else the focused or last focused or first open one. Nothing about the
  // command or the program is logged.
  const confirmerDeps: ConfirmerDeps = {
    windowById: (windowId) => windows.byId(windowId),
    focusedWindow() {
      const focused = BrowserWindow.getFocusedWindow();
      return focused ? (windows.windowFor(focused.webContents)?.window ?? null) : null;
    },
    anyWindow() {
      for (const id of lastFocused === null ? windows.ids() : [lastFocused, ...windows.ids()]) {
        const window = windows.byId(id);
        if (window) return window;
      }
      return null;
    },
    box: {
      show: (parent, options) =>
        parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options),
    },
  };
  const confirmCommand = createCommandConfirmer(confirmerDeps);
  const confirmProgram = createProgramConfirmer(confirmerDeps);
  const confirmPlugin = createPluginConfirmer(confirmerDeps);
  // Deploy Phase 4 plan §3.6: push-to-deploy's private key, onto the clipboard for 60 s or until the app quits; test
  // builds keep their own.
  const copySecret = createSecretCopier({
    onQuit: (listener) => app.on('will-quit', listener),
    clipboard: testBuild
      ? {
          write: (text) => void (testClipboard = text),
          readText: () => testClipboard,
          clear: () => void (testClipboard = ''),
        }
      : {
          write: (text, marks) => clipboard.write([new ClipboardItem({ 'text/plain': text, ...marks })]),
          readText: () => clipboard.readText(),
          clear: () => clipboard.clear(),
        },
  });
  // Review Phase 3 plan §3.1: the review window, which the core drives over main.reviewWindow.*. Its site never sees
  // the dev server: main's filter refuses its origin, and so does the core's proxy, which inherits the same variable.
  const reviewWindows = createReviewWindows({
    electron: {
      fromPartition: (partition) => session.fromPartition(partition),
      createWindow: (options) => new BrowserWindow({ ...windowIcon, ...options }),
      createView: (options) => new WebContentsView(options),
      appWindow: (windowId) => windows.byId(windowId),
    },
    devServerUrl: app.isPackaged ? null : (process.env['ELECTRON_RENDERER_URL'] ?? null),
    overlayPreload: path.join(__dirname, '../preload/overlay.js'),
    platform: process.platform,
    windowTitle: (title) => t('reviewWindow.title', { title }),
  });
  const supervisor = createCoreSupervisor<MessagePortMain>({
    fork: () =>
      forkCoreProcess(path.join(__dirname, 'core.js'), {
        dataDir,
        logLevel: startLogLevel(logLevelFile, process.env),
        mainLogFile: log.file,
        mcpLauncher: coreMcpLauncher,
        // WP 5.2: the e2e's fake driver registry, from a test build that isn't packaged only (review of #506).
        testRegistry: testRegistryOf(process.env, { packaged: app.isPackaged }),
      }),
    createChannel: () => new MessageChannelMain(),
    onStart(child) {
      currentCore = child as UtilityProcess;
      log.info('Core started', { pid: currentCore.pid });
      // Each core gets its own `main.*` server on its parent port; the previous one died with its core, and so did the
      // review windows' proxy and state, so its windows close, unreported.
      stopMainRpc?.();
      reviewWindows.closeAll();
      stopMainRpc = serveMainRpc(
        utilityProcessTransport(currentCore),
        secrets,
        egress,
        confirmCommand,
        confirmProgram,
        reviewWindows,
        copySecret,
        confirmPlugin,
      );
      fileGrants.attach(currentCore);
    },
    onCrash: (exitCode) => log.error('Core crashed', { exitCode }),
    onRestart() {
      log.info('Core restarted; windows re-handshake');
      notifier?.restart();
      language?.restart();
      logLevel?.restart();
      fatalScreen?.close();
      fatalScreen = null;
      for (const id of windows.ids()) windows.byId(id)?.webContents.send(CORE_RESTARTED_CHANNEL);
    },
    onFatal(info) {
      log.error('Core crashed too often; showing the fatal screen', { ...info });
      fatalScreen = showFatalScreen({
        info,
        logsDir,
        onRestart: () => supervisor.restart(),
        ...(testBuild ? { writeClipboard: (text: string) => (testClipboard = text) } : {}),
        ...windowIcon,
        mode: windowMode,
      });
    },
  });

  /** A long-lived core client of the main process's own, for subscriptions, or null while the core is down. */
  function openCoreClient(): CoreClient | null {
    const port = supervisor.connectMain();
    return port ? createCoreClient(electronPortTransport(port)) : null;
  }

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

  // macOS: the bundle's command-line launcher (CONN-10); the Windows and Linux installers put it on the PATH.
  const cli =
    process.platform === 'darwin'
      ? commandLineTool({
          launcher: path.join(process.resourcesPath, 'bin', brand.executableName),
          name: brand.executableName,
          dirs: cliDirs(app.getPath('home')),
          async show(box) {
            log.info('Command-line tool', { type: box.type, message: box.message });
            await dialog.showMessageBox({ type: box.type, message: box.message, detail: box.detail });
          },
        })
      : undefined;
  const menus = createMenuController({
    platform: process.platform,
    appName: brand.name,
    commandLineTool: cli,
  });
  const deletedWorkspaces: string[] = [];
  const deliveries: { windowId: string; request: OpenRequest }[] = [];
  let lastFocused: string | null = null;
  // Hunt 5 F11, F12: a window's page is asked before the window closes or the app quits, so unsaved work is never
  // thrown away behind its back. The question goes to the front.
  const closeGuard = createCloseGuard({
    ids: () => windows.ids(),
    ask(windowId, reason, insist) {
      const window = windows.byId(windowId);
      if (!window) return;
      raiseWindow(window, windowMode);
      window.webContents.send(IPC.menuCommand, CLOSE_WINDOW_COMMAND, { reason, insist });
    },
    close: (windowId) => windows.byId(windowId)?.close(),
    quit: () => app.quit(),
  });

  const windows = createWindowManager({
    stateFile: path.join(dataDir, 'windows.json'),
    preloadPath: path.join(__dirname, '../preload/index.js'),
    devTools: devToolsAllowed({ isPackaged: app.isPackaged, env: process.env }),
    ...windowIcon,
    mode: windowMode,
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
    mayClose: (windowId, reason) => closeGuard.mayClose(windowId, reason),
    onCreated(window, windowId) {
      window.setTitle(brand.name);
      menus.windowCreated(windowId, window);
      window.on('focus', () => {
        lastFocused = windowId;
        menus.windowFocused(windowId, window);
      });
      window.on('closed', () => {
        menus.windowClosed(windowId);
        openRequests.closed(windowId);
        closeGuard.forget(windowId);
        if (lastFocused === windowId) lastFocused = null;
      });
      // A page that loads again, crashes or hangs isn't listening for the close guard's question until it says so: a
      // hung page never answers, and must not keep its window, or the app, from closing.
      window.webContents.on('did-start-navigation', (details) => {
        if (details.isMainFrame && !details.isSameDocument) closeGuard.setReady(windowId, false);
      });
      window.on('unresponsive', () => closeGuard.setReady(windowId, false));
      // A crashed renderer is reloaded; its workspace comes back from the app store (spec 01 §9).
      window.webContents.on('render-process-gone', (_event, details) => {
        closeGuard.setReady(windowId, false);
        log.error('Renderer gone', { windowId, reason: details.reason });
        if (details.reason !== 'clean-exit' && !window.isDestroyed()) window.webContents.reload();
      });
    },
    onClosedByUser(windowId) {
      deletedWorkspaces.push(windowId);
      void callCore((client) => client.workspace.deleteWindow({ windowId })).catch((error: unknown) =>
        log.warn('Could not delete a closed window’s workspace', { windowId, error: String(error) }),
      );
    },
  });

  const openRequests = createOpenRequestRouter({
    target() {
      const focused = BrowserWindow.getFocusedWindow();
      const focusedId = focused ? windows.windowFor(focused.webContents)?.id : undefined;
      if (focusedId) return focusedId;
      if (lastFocused && windows.byId(lastFocused)) return lastFocused;
      return windows.ids()[0] ?? null;
    },
    send(windowId, request) {
      deliveries.push({ windowId, request });
      windows.byId(windowId)?.webContents.send(IPC.openRequest, request);
    },
    createWindow: () => void windows.createWindow(),
  });

  hardenWebContents({
    isAppContents: (contents) => windows.windowFor(contents) !== null,
    isReviewSite: (contents) => reviewWindows.isReviewSite(contents),
  });

  ipcMain.on(CONNECT_CORE_CHANNEL, (event) => {
    const owner = windows.windowFor(event.sender);
    if (owner) supervisor.connectWindow(event.sender, owner.id);
  });
  const fromWindows = { windowFor: (contents: Electron.WebContents) => windows.windowFor(contents) };
  registerWindowIpc({
    ...fromWindows,
    newWindow: (options) => windows.createWindow(options),
    setBackground: (color) => windows.setBackground(color),
    isTestBuild: testBuild,
    crashCore: () => supervisor.crash(),
    closeAnswered: (windowId) => closeGuard.answered(windowId),
    commandsReady: (windowId) => closeGuard.setReady(windowId, true),
  });
  registerDialogIpc({ ...fromWindows, grant: (access, paths) => fileGrants.grant(access, paths) });
  onMessage(fromWindows, IPC.setMenuModel, ({ id, window }, model) =>
    menus.setModel(id, window, check.menuModel(model)),
  );
  onMessage(fromWindows, IPC.openRequestsReady, ({ id }) => openRequests.ready(id));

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
        if (!window) return;
        focusTestWindow(window, windowMode);
        // A background app (as under Playwright) gets no OS focus event; send the one the OS would.
        window.emit('focus');
      },
      menuBarAutoHide: (windowId) => windows.byId(windowId)?.isMenuBarAutoHide() ?? false,
      pendingOpenRequests: (windowId) => openRequests.pending(windowId),
      openRequestDeliveries: () => [...deliveries],
      webPreferences: (windowId) => {
        const prefs = windows.webPreferences(windowId);
        return {
          sandbox: prefs?.sandbox,
          contextIsolation: prefs?.contextIsolation,
          nodeIntegration: prefs?.nodeIntegration,
          nodeIntegrationInSubFrames: prefs?.nodeIntegrationInSubFrames,
          webSecurity: prefs?.webSecurity,
          devTools: prefs?.devTools,
          spellcheck: prefs?.spellcheck,
        };
      },
      appIcon: () => ({ ...icon, loads: !nativeImage.createFromPath(icon.path).isEmpty() }),
      sandboxEnabled: () => app.commandLine.hasSwitch('enable-sandbox'),
      secretsRoundTrip: (plaintext) =>
        new Promise((resolve, reject) => {
          const core = currentCore;
          if (!core) return reject(new Error('The core is not running.'));
          const id = Math.random().toString(36).slice(2);
          const onCoreMessage = (message: unknown): void => {
            const data = message as { type?: unknown; id?: unknown; error?: string } | null;
            if (data?.type !== TEST_SECRETS_RESULT_MESSAGE || data.id !== id) return;
            core.off('message', onCoreMessage);
            if (data.error) reject(new Error(data.error));
            else resolve(data as never);
          };
          core.on('message', onCoreMessage);
          core.postMessage({ type: TEST_SECRETS_MESSAGE, id, plaintext });
        }),
      queryTimings: () =>
        new Promise((resolve, reject) => {
          const core = currentCore;
          if (!core) return reject(new Error('The core is not running.'));
          const id = Math.random().toString(36).slice(2);
          const onCoreMessage = (message: unknown): void => {
            const data = message as { type?: unknown; id?: unknown; timings?: unknown } | null;
            if (data?.type !== TEST_QUERY_TIMINGS_RESULT_MESSAGE || data.id !== id) return;
            core.off('message', onCoreMessage);
            resolve((data.timings ?? []) as never);
          };
          core.on('message', onCoreMessage);
          core.postMessage({ type: TEST_QUERY_TIMINGS_MESSAGE, id });
        }),
      coreDriverCount: () => callCore(async (client) => (await client.drivers.list()).length),
      appMetrics: () =>
        app.getAppMetrics().map((metric) => ({
          type: metric.type,
          pid: metric.pid,
          workingSetKb: metric.memory.workingSetSize,
        })),
    });
  }

  // Quit: first every window's page agrees (close-guard.ts); then keep every window for restore, and let the core
  // close its connections (at most 3 s).
  let coreStopped = false;
  app.on('before-quit', (event) => {
    if (!closeGuard.mayQuit()) {
      event.preventDefault();
      return;
    }
    windows.beginQuit();
    if (coreStopped) return;
    event.preventDefault();
    notifier?.stop();
    language?.stop();
    logLevel?.stop();
    void supervisor.shutdown().finally(() => {
      coreStopped = true;
      egress.stop();
      log.info('Quit');
      app.quit();
    });
  });

  supervisor.start();
  language = createLanguageFollower({
    openCoreClient,
    preferred: () => app.getPreferredSystemLanguages(),
    available: mainLanguages(),
    apply(tag) {
      setLanguage(tag);
      menus.refresh();
    },
    log,
  });
  language.start();
  logLevel = followSetting({
    openCoreClient,
    key: 'privacy.logLevel',
    onValue: (level) => logLevelFile.save(level),
    log,
  });
  logLevel.start();
  windows.restoreWindows();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) windows.createWindow();
  });

  routeOpenRequest = (request) => openRequests.open(request);
  notifier = createNotifier({
    scheme: brand.executableName,
    openCoreClient,
    // A test build that hides its windows shows no OS notifications either.
    supported: () => windowMode !== 'hidden' && Notification.isSupported(),
    anyWindowFocused: () => BrowserWindow.getFocusedWindow() !== null,
    create(options) {
      const shown = new Notification(options);
      return {
        onClick: (cb) => void shown.on('click', cb),
        onClose: (cb) => void shown.on('close', cb),
        show: () => shown.show(),
      };
    },
    focusWindow() {
      const id = lastFocused !== null && windows.byId(lastFocused) ? lastFocused : windows.ids()[0];
      const window = id === undefined ? undefined : windows.byId(id);
      if (!window) {
        void windows.createWindow();
        return;
      }
      raiseWindow(window, windowMode);
    },
    openRequest,
    log,
  });
  notifier.start();
  for (const request of [
    ...earlyOpenRequests.splice(0),
    ...parseOpenRequests(process.argv, { cwd: process.cwd(), isPackaged: app.isPackaged }),
  ])
    openRequest(request);

  void initUpdater({
    log,
    dataDir,
    testBuild,
    installKind,
    callCore,
    openCoreClient() {
      const port = supervisor.connectMain();
      return port ? createCoreClient(electronPortTransport(port)) : null;
    },
  }).catch((error: unknown) => log.warn('Could not start the updater', { error: String(error) }));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  log.info('Starting', { version: app.getVersion(), platform: process.platform, packaged: app.isPackaged });
  process.on('uncaughtException', (error) => log.error('Uncaught exception', { error: String(error) }));

  app.on('second-instance', (_event, argv, workingDirectory) => {
    const [existing] = BrowserWindow.getAllWindows();
    if (existing) raiseWindow(existing, windowMode);
    for (const request of parseOpenRequests(argv, { cwd: workingDirectory, isPackaged: app.isPackaged }))
      openRequest(request);
  });

  // macOS: files opened with the app (Finder, Dock, `open -a`), possibly before it is ready.
  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    openRequest({ kind: 'file', path: filePath });
  });

  // The app's links (suite principles §5.2). macOS delivers them as `open-url`, possibly before the app is ready;
  // Windows and Linux start the app (or a second instance) with the link in argv. The renderer always shows them on
  // a confirmation sheet first.
  app.on('open-url', (event, url) => {
    event.preventDefault();
    openRequest({ kind: 'url', url, source: 'external' });
  });
  const registration = protocolRegistration({
    scheme: brand.executableName,
    isPackaged: app.isPackaged,
    env: process.env,
    platform: process.platform,
    execPath: process.execPath,
    argv: process.argv,
  });
  if (registration) {
    const registered = registration.path
      ? app.setAsDefaultProtocolClient(registration.scheme, registration.path, registration.args)
      : app.setAsDefaultProtocolClient(registration.scheme);
    log.info('Registered the link scheme', { scheme: registration.scheme, registered });
  }

  // macOS keeps the app running with no windows; `activate` reopens one.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  void app.whenReady().then(main);
}
