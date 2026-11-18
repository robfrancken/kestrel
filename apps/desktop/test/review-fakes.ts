import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  Session,
  WebContents,
  WebContentsView,
  WebContentsViewConstructorOptions,
} from 'electron';

import type { ReviewElectron } from '../src/main/review-window';

// Electron's objects for the review window's tests (review Phase 3 plan §3.1, PR 7), as egress.test.ts fakes sessions:
// each records what main set on it and lets the test fire its events as Electron would.

type Listener = (...args: unknown[]) => unknown;

/** An event emitter the test fires by name. */
export class Emitter {
  readonly listeners = new Map<string, Listener[]>();
  on(name: string, listener: Listener): this {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
    return this;
  }
  once(name: string, listener: Listener): this {
    const wrapped: Listener = (...args) => {
      this.off(name, wrapped);
      return listener(...args);
    };
    return this.on(name, wrapped);
  }
  off(name: string, listener: Listener): this {
    this.listeners.set(
      name,
      (this.listeners.get(name) ?? []).filter((each) => each !== listener),
    );
    return this;
  }
  removeListener(name: string, listener: Listener): this {
    return this.off(name, listener);
  }
  emit(name: string, ...args: unknown[]): void {
    for (const listener of this.listeners.get(name) ?? []) listener(...args);
  }
}

/** Electron's Event: `preventDefault` recorded. */
export function electronEvent<T extends object>(
  fields: T = {} as T,
): T & {
  defaultPrevented: boolean;
  preventDefault(): void;
} {
  return {
    ...fields,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
  };
}

export class FakeDebugger extends Emitter {
  attached = false;
  version: string | null = null;
  readonly commands: { method: string; params: unknown }[] = [];
  /** Answers by method; a function may throw to fail the command. */
  readonly answers = new Map<string, (params: unknown) => unknown>();
  /** Commands waiting for a document, as a view's do until it has loaded something (Electron 44). */
  private waiting: (() => void)[] | null;

  /** `needsDocument`: a view's debugger, which answers nothing until its contents load a page. */
  constructor(needsDocument = false) {
    super();
    this.waiting = needsDocument ? [] : null;
  }

  /** Its contents loaded a page: the commands that waited for one are answered. */
  documentLoaded(): void {
    const waiting = this.waiting ?? [];
    this.waiting = null;
    for (const answer of waiting) answer();
  }

  attach(version: string): void {
    this.attached = true;
    this.version = version;
  }
  detach(): void {
    this.attached = false;
  }
  isAttached(): boolean {
    return this.attached;
  }
  sendCommand(method: string, params?: unknown): Promise<unknown> {
    this.commands.push({ method, params });
    const answer = (): Promise<unknown> => {
      try {
        return Promise.resolve(this.answers.get(method)?.(params) ?? {});
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
    };
    const waiting = this.waiting;
    if (waiting === null) return answer();
    return new Promise<void>((resolve) => waiting.push(resolve)).then(answer);
  }
  /** A DevTools Protocol event, as the debugger's `message` event carries it. */
  event(method: string, params: unknown): void {
    this.emit('message', {}, method, params);
  }
}

export class FakeImage {
  constructor(
    public width: number,
    public height: number,
    public bytes: number,
  ) {}
  getSize(): { width: number; height: number } {
    return { width: this.width, height: this.height };
  }
  toPNG(): Buffer {
    return Buffer.alloc(this.bytes, 1);
  }
  resize(options: { width: number }): FakeImage {
    const scale = options.width / this.width;
    return new FakeImage(
      options.width,
      Math.round(this.height * scale),
      Math.round(this.bytes * scale * scale),
    );
  }
}

let nextContentsId = 1;

export class FakeContents extends Emitter {
  readonly id = nextContentsId++;
  url = '';
  title = 'Shop';
  readonly loaded: string[] = [];
  readonly sent: { channel: string; payload: unknown }[] = [];
  openHandler: ((details: { url: string }) => { action: string }) | null = null;
  rtcPolicy: string | null = null;
  devToolsMode: string | null = null;
  closed = false;
  image = new FakeImage(1280, 800, 200_000);
  readonly debugger = new FakeDebugger(true);
  readonly history = { back: 0, forward: 0, reload: 0 };
  readonly navigationHistory = {
    goBack: () => void this.history.back++,
    goForward: () => void this.history.forward++,
    canGoBack: () => true,
    canGoForward: () => true,
  };
  loadURL(url: string): Promise<void> {
    this.loaded.push(url);
    this.debugger.documentLoaded();
    return Promise.resolve();
  }
  reload(): void {
    this.history.reload++;
  }
  setWindowOpenHandler(handler: (details: { url: string }) => { action: string }): void {
    this.openHandler = handler;
  }
  setWebRTCIPHandlingPolicy(policy: string): void {
    this.rtcPolicy = policy;
  }
  getURL(): string {
    return this.url;
  }
  getTitle(): string {
    return this.title;
  }
  openDevTools(options: { mode: string }): void {
    this.devToolsMode = options.mode;
  }
  isDevToolsOpened(): boolean {
    return this.devToolsMode !== null;
  }
  closeDevTools(): void {
    this.devToolsMode = null;
  }
  capturePage(): Promise<FakeImage> {
    return Promise.resolve(this.image);
  }
  send(channel: string, payload: unknown): void {
    this.sent.push({ channel, payload });
  }
  close(): void {
    this.closed = true;
  }
  isDestroyed(): boolean {
    return this.closed;
  }
}

type FilterListener = (
  details: { url: string; webContentsId?: number },
  callback: (response: { cancel?: boolean }) => void,
) => void;

export class FakeSession extends Emitter {
  permissionRequest:
    ((contents: unknown, permission: string, callback: (granted: boolean) => void) => void) | null = null;
  permissionCheck: ((contents: unknown, permission: string) => boolean) | null = null;
  devicePermission: ((details: unknown) => boolean) | null = null;
  displayMedia: ((request: unknown, callback: (streams: object) => void) => void) | null = null;
  spellcheck = true;
  proxy: object | null = null;
  filter: FilterListener | null = null;
  readonly cleared: string[] = [];
  readonly webRequest = {
    onBeforeRequest: (listener: FilterListener | null) => {
      this.filter = listener;
    },
  };
  setPermissionRequestHandler(handler: FakeSession['permissionRequest']): void {
    this.permissionRequest = handler;
  }
  setPermissionCheckHandler(handler: FakeSession['permissionCheck']): void {
    this.permissionCheck = handler;
  }
  setDevicePermissionHandler(handler: FakeSession['devicePermission']): void {
    this.devicePermission = handler;
  }
  setDisplayMediaRequestHandler(handler: FakeSession['displayMedia']): void {
    this.displayMedia = handler;
  }
  setSpellCheckerEnabled(enabled: boolean): void {
    this.spellcheck = enabled;
  }
  setProxy(config: object): Promise<void> {
    this.proxy = config;
    return Promise.resolve();
  }
  clearStorageData(): Promise<void> {
    this.cleared.push('storage');
    return Promise.resolve();
  }
  clearCache(): Promise<void> {
    this.cleared.push('cache');
    return Promise.resolve();
  }
  clearAuthCache(): Promise<void> {
    this.cleared.push('auth');
    return Promise.resolve();
  }
  closeAllConnections(): Promise<void> {
    this.cleared.push('connections');
    return Promise.resolve();
  }
  /** Runs `url` through the filter: true when it may go ahead. */
  request(url: string, webContentsId?: number): boolean {
    let answer: { cancel?: boolean } | null = null;
    if (!this.filter) throw new Error('no filter');
    this.filter(
      { url, ...(webContentsId === undefined ? {} : { webContentsId }) },
      (response) => (answer = response),
    );
    if (answer === null) throw new Error('the filter did not answer');
    return (answer as { cancel?: boolean }).cancel !== true;
  }
}

type Bounds = { x: number; y: number; width: number; height: number };

export class FakeWindow extends Emitter {
  readonly webContents = new FakeContents();
  readonly children: FakeView[] = [];
  readonly contentView = { addChildView: (view: FakeView) => void this.children.push(view) };
  bounds: Bounds = { x: 100, y: 80, width: 1200, height: 800 };
  shown = false;
  destroyed = false;
  ignoresMouse = false;
  constructor(readonly options: BrowserWindowConstructorOptions) {
    super();
  }
  getBounds(): Bounds {
    return this.bounds;
  }
  getContentSize(): number[] {
    return [this.bounds.width, this.bounds.height - 28];
  }
  getContentBounds(): Bounds {
    return { ...this.bounds, y: this.bounds.y + 28, height: this.bounds.height - 28 };
  }
  setBounds(bounds: Bounds): void {
    this.bounds = bounds;
  }
  show(): void {
    this.shown = true;
  }
  showInactive(): void {
    this.shown = true;
  }
  hide(): void {
    this.shown = false;
  }
  setIgnoreMouseEvents(ignore: boolean): void {
    this.ignoresMouse = ignore;
  }
  loadURL(url: string): Promise<void> {
    return this.webContents.loadURL(url);
  }
  focus(): void {}
  close(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('closed');
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
}

export class FakeView {
  readonly webContents = new FakeContents();
  bounds: Bounds = { x: 0, y: 0, width: 0, height: 0 };
  constructor(readonly options: WebContentsViewConstructorOptions) {}
  setBounds(bounds: Bounds): void {
    this.bounds = bounds;
  }
  getBounds(): Bounds {
    return this.bounds;
  }
}

/** The Electron seam, recording each session, window and view it made. */
export function fakeElectron() {
  const sessions = new Map<string, FakeSession>();
  const windows: FakeWindow[] = [];
  const views: FakeView[] = [];
  const app = new FakeWindow({});
  app.bounds = { x: 40, y: 40, width: 1400, height: 900 };
  const electron: ReviewElectron = {
    fromPartition: (partition) => {
      const session = sessions.get(partition) ?? new FakeSession();
      sessions.set(partition, session);
      return session as unknown as Session;
    },
    createWindow: (options) => {
      const window = new FakeWindow(options);
      windows.push(window);
      return window as unknown as BrowserWindow;
    },
    createView: (options) => {
      const view = new FakeView(options);
      views.push(view);
      return view as unknown as WebContentsView;
    },
    appWindow: (windowId) => (windowId === 'w1' ? (app as unknown as BrowserWindow) : null),
  };
  return { electron, sessions, windows, views, app };
}

export const asContents = (contents: FakeContents): WebContents => contents as unknown as WebContents;
