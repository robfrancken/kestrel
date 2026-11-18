import type { MenuModel, OpenRequest, PreloadApi } from '@suite/contracts';
import { contextBridge, ipcRenderer } from 'electron';

import {
  CONNECT_CORE_CHANNEL,
  CORE_PORT_CHANNEL,
  CORE_PORT_MESSAGE,
  CORE_RESTARTED_CHANNEL,
  IPC,
  PRELOAD_ARG,
} from '../shared/handshake';
import * as check from '../shared/validate';

// The preload (WP 1.8 item 5): implements PreloadApi (spec 02 §10) as `window.suite`. It never exposes ipcRenderer;
// every argument is checked here before it reaches IPC (and again in the main process).

const arg = (prefix: string): string =>
  process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length) ?? '';
const isTestBuild = arg(PRELOAD_ARG.testBuild) === '1';

// Pass the core port into the page: Electron's documented pattern for context-isolated windows (spec 01 §2.4).
ipcRenderer.on(CORE_PORT_CHANNEL, (event) => {
  window.postMessage({ type: CORE_PORT_MESSAGE }, '*', event.ports);
});

type Listener<A extends unknown[]> = (...args: A) => void;

/** A set of page callbacks fed by one IPC channel; returns `subscribe`. */
function channel<A extends unknown[]>(
  name: string,
  decode: (...payload: unknown[]) => A | null,
  onFirst?: () => void,
): (cb: unknown) => () => void {
  const listeners = new Set<Listener<A>>();
  let first = true;
  ipcRenderer.on(name, (_event, ...payload: unknown[]) => {
    const args = decode(...payload);
    if (args) for (const listener of [...listeners]) listener(...args);
  });
  return (cb) => {
    const listener = check.callback<Listener<A>>(cb);
    listeners.add(listener);
    if (first) {
      first = false;
      onFirst?.();
    }
    return () => {
      listeners.delete(listener);
    };
  };
}

const onCoreRestart = channel<[]>(CORE_RESTARTED_CHANNEL, () => []);
const onMenuCommand = channel<[string, unknown]>(
  IPC.menuCommand,
  (commandId, args) => (typeof commandId === 'string' ? [commandId, args] : null),
  // From now on main asks this page before its window closes or the app quits (close-guard.ts).
  () => ipcRenderer.send(IPC.commandsReady),
);
const onOpenRequest = channel<[OpenRequest]>(
  IPC.openRequest,
  (request) => {
    try {
      return [check.openRequest(request)];
    } catch {
      return null;
    }
  },
  () => ipcRenderer.send(IPC.openRequestsReady),
);

/** What crosses into the page. `connectCore` is assembled in the page's world, where the port arrives. */
const bridge = {
  info: {
    platform: process.platform as PreloadApi['platform'],
    versions: {
      app: arg(PRELOAD_ARG.appVersion),
      electron: process.versions['electron'] ?? '',
      chrome: process.versions['chrome'] ?? '',
      node: process.versions['node'] ?? '',
    },
    windowId: arg(PRELOAD_ARG.windowId),
    isTestBuild,
  },
  portMessage: CORE_PORT_MESSAGE,
  requestCorePort: (): void => ipcRenderer.send(CONNECT_CORE_CHANNEL),
  onCoreRestart,
  dialogs: {
    openFile: async (opts: unknown): Promise<string[] | null> =>
      (await ipcRenderer.invoke(IPC.openFile, check.openFileOptions(opts))) as string[] | null,
    saveFile: async (opts: unknown): Promise<string | null> =>
      (await ipcRenderer.invoke(IPC.saveFile, check.saveFileOptions(opts))) as string | null,
    openDirectory: async (opts: unknown): Promise<string | null> =>
      (await ipcRenderer.invoke(IPC.openDirectory, check.openDirectoryOptions(opts))) as string | null,
  },
  shell: {
    openExternal: async (url: unknown): Promise<void> => {
      await ipcRenderer.invoke(IPC.openExternal, check.url(url));
    },
    showItemInFolder: (path: unknown): void => ipcRenderer.send(IPC.showItemInFolder, check.filePath(path)),
  },
  menu: {
    setModel: (model: unknown): void =>
      ipcRenderer.send(IPC.setMenuModel, check.menuModel(model) satisfies MenuModel),
    onCommand: onMenuCommand,
  },
  window: {
    setAccent: (color: unknown): void => ipcRenderer.send(IPC.setAccent, check.accent(color)),
    setBackground: (color: unknown): void => ipcRenderer.send(IPC.setBackground, check.background(color)),
    setTitle: (title: unknown): void => ipcRenderer.send(IPC.setTitle, check.text(title, 'title')),
    newWindow: (opts?: unknown): void => ipcRenderer.send(IPC.newWindow, check.newWindowOptions(opts)),
    close: (): void => ipcRenderer.send(IPC.closeWindow),
    onOpenRequest,
  },
  // Test builds only (SUITE_TEST=1): force-crash the core, read app metrics.
  test: isTestBuild
    ? {
        crashCore: async (): Promise<void> => {
          await ipcRenderer.invoke(IPC.testCrashCore);
        },
        metrics: (): Promise<unknown> => ipcRenderer.invoke(IPC.testMetrics),
      }
    : null,
};

export type PreloadBridge = typeof bridge;

/**
 * Runs in the page's world: builds `window.suite` from the bridge and adds `connectCore`, which listens for the port
 * the preload posts (a MessagePort can't be returned through the context bridge). Must stay self-contained: it is
 * serialized into the page.
 */
function installInMainWorld(b: PreloadBridge): void {
  const waiting: ((port: MessagePort) => void)[] = [];
  window.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as { type?: unknown } | null;
    const port = event.ports[0];
    if (event.source !== window || data?.type !== b.portMessage || !port) return;
    const resolve = waiting.shift();
    if (resolve) resolve(port);
    else port.close();
  });
  const connectCore = (): Promise<MessagePort> =>
    new Promise((resolve) => {
      waiting.push(resolve);
      b.requestCorePort();
    });
  const freeze = <T extends object>(value: T): T => {
    for (const nested of Object.values(value))
      if (typeof nested === 'object' && nested !== null) freeze(nested);
    return Object.freeze(value);
  };
  const api = freeze({
    platform: b.info.platform,
    versions: { ...b.info.versions },
    windowId: b.info.windowId,
    isTestBuild: b.info.isTestBuild,
    connectCore,
    onCoreRestart: b.onCoreRestart,
    dialogs: { ...b.dialogs },
    shell: { ...b.shell },
    menu: { ...b.menu },
    window: { ...b.window },
  });
  Object.defineProperty(window, 'suite', { value: api, enumerable: true });
  if (b.test)
    Object.defineProperty(window, 'suiteTestHooks', { value: freeze({ ...b.test }), enumerable: false });
}

contextBridge.executeInMainWorld({ func: installInMainWorld, args: [bridge] });
