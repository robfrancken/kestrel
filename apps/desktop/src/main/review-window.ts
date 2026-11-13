import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  Session,
  WebContents,
  WebContentsView,
  WebContentsViewConstructorOptions,
  WebPreferences,
} from 'electron';

import {
  suiteError,
  type BrowserChangeReason,
  type MAIN_METHODS,
  type MainMethods,
  type ParsedParamsOf,
} from '@suite/contracts';
import { originRefuser } from '@suite/egress';

import { createSiteCapture, fitPng, type SiteCapture } from './review-capture';
import { createSiteOverlay, type SiteOverlay } from './review-overlay';
import {
  guardContents,
  guardSession,
  judgeNavigation,
  reportedUrl,
  siteLists,
  type SiteHooks,
  type SiteLists,
  type SiteVerdict,
} from './review-site';

// The review window (review Phase 3 plan §3.1, WP 14.15, REVIEW-18, review focus 1). Main shows a site it didn't write
// in a BrowserWindow of its own (not a WindowManager window, so no IPC handler answers it) holding one sandboxed
// WebContentsView with no preload, in an in-memory partition of its own (`review-<browserId>`, never `persist:`). Every
// connection goes through the core's proxy, whose challenge main answers with the window's credentials; main's filter
// cancels what the window's lists don't cover, the dev server's origin and the app's pages; every permission, device
// and download is refused. The core drives it through main.reviewWindow.*; main.reviewWindow.changed says what
// happened. Nothing here logs: the open call's params carry the proxy password.

// What main's server hands the calls: parsed, so the defaults are filled in.
type Params<M extends keyof MainMethods> = ParsedParamsOf<typeof MAIN_METHODS, M>;
type Change = { browserId: string; reason: BrowserChangeReason; url?: string; host?: string; port?: number };

/** The Electron objects the review window makes, behind a seam its tests fake. */
export interface ReviewElectron {
  fromPartition(partition: string): Session;
  createWindow(options: BrowserWindowConstructorOptions): BrowserWindow;
  createView(options: WebContentsViewConstructorOptions): WebContentsView;
  /** The app window an id names, to open beside; null for an unknown one. */
  appWindow(windowId: string): BrowserWindow | null;
}

export interface ReviewWindowDeps {
  electron: ReviewElectron;
  /** The app's dev server (ELECTRON_RENDERER_URL) in a development build; null otherwise. */
  devServerUrl: string | null;
  overlayPreload: string;
  platform: NodeJS.Platform;
  /** The window's title from the core's ("acme/shop #128 · Review window"). */
  windowTitle(title: string): string;
  now?: () => number;
  every?: (ms: number, run: () => void) => () => void;
}

export interface ReviewWindows {
  open(params: Params<'main.reviewWindow.open'>): Promise<void>;
  navigate(params: Params<'main.reviewWindow.navigate'>): Promise<void>;
  allow(params: Params<'main.reviewWindow.allow'>): void;
  capture(
    params: Params<'main.reviewWindow.capture'>,
  ): Promise<MainMethods['main.reviewWindow.capture']['result']>;
  overlay(params: Params<'main.reviewWindow.overlay'>): Promise<void>;
  close(params: { browserId: string }): void;
  /** Closes every window, as when the core that opened them is gone. */
  closeAll(): void;
  /** The one exception hardenWebContents makes (security.ts): a review window's site view. */
  isReviewSite: (contents: WebContents) => boolean;
  /** Sends main.reviewWindow.changed to `emit` (the current core's) instead; returns a function that stops it. */
  listen(emit: (change: Change) => void): () => void;
}

interface Site {
  id: string;
  host: BrowserWindow;
  view: WebContentsView;
  session: Session;
  lists: SiteLists;
  capture: SiteCapture;
  overlay: SiteOverlay;
}

/** Q4: the site's own DevTools, which inspect the site only. Everything else as plan §3.1.3 lists it. */
function sitePreferences(partition: string): WebPreferences {
  return {
    partition,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    nodeIntegrationInWorker: false,
    webviewTag: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    safeDialogs: true,
    navigateOnDragDrop: false,
    spellcheck: false,
    autoplayPolicy: 'document-user-activation-required',
    devTools: true,
  };
}

const BLOCKED_NOTICE_MS = 1_000;
const BLOCKED_KEYS_MAX = 500;
/** Notices per window per second, whatever the hosts: random subdomains can't flood the core (review of #371). */
const BLOCKED_NOTICES_PER_SECOND = 10;

export function createReviewWindows(deps: ReviewWindowDeps): ReviewWindows {
  const now = deps.now ?? (() => Date.now());
  const every =
    deps.every ??
    ((ms, run) => {
      const timer = setInterval(run, ms);
      return () => clearInterval(timer);
    });
  const sites = new Map<string, Site>();
  const siteContents = new WeakSet<WebContents>();
  const devServer = deps.devServerUrl === null ? null : new URL(deps.devServerUrl);
  const refuses = originRefuser(
    devServer
      ? [
          {
            host: devServer.hostname,
            port: Number(devServer.port) || (devServer.protocol === 'https:' ? 443 : 80),
          },
        ]
      : [],
  );
  let emit: ((change: Change) => void) | null = null;
  /** When each window last reported a refused host and port: at most once a second each. */
  const noticed = new Map<string, number>();
  /** Each window's notices in the current second. */
  const budgets = new Map<string, { second: number; count: number }>();

  const report = (change: Change): void => emit?.(change);

  function blocked(site: Site, verdict: SiteVerdict, url?: string): void {
    if (verdict.allowed || verdict.host === undefined || verdict.port === undefined) return;
    const key = `${site.id}|${verdict.host}|${verdict.port}`;
    const last = noticed.get(key);
    if (last !== undefined && now() - last < BLOCKED_NOTICE_MS) return;
    const second = Math.floor(now() / BLOCKED_NOTICE_MS);
    const budget = budgets.get(site.id);
    if (budget?.second === second && budget.count >= BLOCKED_NOTICES_PER_SECOND) return;
    budgets.set(site.id, { second, count: budget?.second === second ? budget.count + 1 : 1 });
    if (noticed.size >= BLOCKED_KEYS_MAX) noticed.clear();
    noticed.set(key, now());
    const reported = url === undefined ? undefined : reportedUrl(url);
    report({
      browserId: site.id,
      reason: 'blocked',
      host: verdict.host,
      port: verdict.port,
      ...(reported?.startsWith('https:') ? { url: reported } : {}),
    });
  }

  function find(browserId: string): Site {
    const site = sites.get(browserId);
    if (!site) throw suiteError('NOT_FOUND', 'That review window is closed');
    return site;
  }

  function covered(site: Pick<Site, 'lists'>, url: string): void {
    if (!judgeNavigation(url, true, site.lists, refuses).allowed)
      throw suiteError('INVALID_INPUT', 'The review window may not open that address', {
        data: { reason: 'notCovered' },
      });
  }

  /** What the site view's guards (review-site.ts) tell this window. */
  function hooks(site: Site): SiteHooks {
    return {
      lists: () => site.lists,
      refuses,
      blocked: (verdict, url) => blocked(site, verdict, url),
      navigated: (url) => navigated(site, url),
      report: (reason) => report({ browserId: site.id, reason }),
    };
  }

  function navigated(site: Site, url: string): void {
    const reported = reportedUrl(url);
    report({ browserId: site.id, reason: 'navigated', ...(reported === undefined ? {} : { url: reported }) });
    void site.capture.attach().catch(() => undefined);
  }

  function placeView(site: Site): void {
    const [width = 0, height = 0] = site.host.getContentSize();
    site.view.setBounds({ x: 0, y: 0, width, height });
    site.overlay.place();
  }

  /** The window's end, however it came: its partition cleared, its view closed, the core told once (`quiet`: not). */
  function finished(site: Site, quiet = false): void {
    if (sites.get(site.id) !== site) return;
    sites.delete(site.id);
    budgets.delete(site.id);
    site.overlay.close();
    const contents = site.view.webContents;
    siteContents.delete(contents);
    if (!contents.isDestroyed()) contents.close();
    site.session.webRequest.onBeforeRequest(null);
    const ses = site.session;
    void ses
      .clearStorageData()
      .then(() => ses.clearCache())
      .then(() => ses.clearAuthCache())
      .then(() => ses.closeAllConnections())
      .catch(() => undefined);
    if (!quiet) report({ browserId: site.id, reason: 'closed' });
  }

  function hostOptions(params: Params<'main.reviewWindow.open'>): BrowserWindowConstructorOptions {
    const beside = params.ownerWindowId === null ? null : deps.electron.appWindow(params.ownerWindowId);
    const bounds = beside?.getBounds();
    return {
      title: deps.windowTitle(params.title),
      ...(bounds ? { x: bounds.x + 48, y: bounds.y + 48, width: bounds.width, height: bounds.height } : {}),
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: false,
        spellcheck: false,
      },
    };
  }

  /** The window, its view and its partition, registered: not yet guarded, shown or loaded. */
  function created(params: Params<'main.reviewWindow.open'>, lists: SiteLists): Site {
    const partition = `review-${params.browserId}`;
    const session = deps.electron.fromPartition(partition);
    const host = deps.electron.createWindow(hostOptions(params));
    const view = deps.electron.createView({ webPreferences: sitePreferences(partition) });
    siteContents.add(view.webContents);
    const capture = createSiteCapture(view.webContents.debugger);
    const site: Site = {
      id: params.browserId,
      host,
      view,
      session,
      lists,
      capture,
      overlay: createSiteOverlay({
        host,
        view,
        createWindow: (options) => deps.electron.createWindow(options),
        preload: deps.overlayPreload,
        readScroll: () => capture.readScroll(),
        capturePage: () => view.webContents.capturePage(),
        every,
      }),
    };
    sites.set(site.id, site);
    host.on('closed', () => finished(site));
    return site;
  }

  return {
    async open(params) {
      if (sites.has(params.browserId))
        throw suiteError('INVALID_INPUT', 'That review window is already open');
      const lists = siteLists(params);
      covered({ lists }, params.url);
      let site: Site | null = null;
      try {
        site = created(params, lists);
        await guardSession(site.session, site.view.webContents.id, params.proxy, hooks(site));
        guardContents(site.view.webContents, params.proxy, deps.platform, hooks(site));
        const opened = site;
        opened.host.contentView.addChildView(opened.view);
        opened.host.on('resize', () => placeView(opened));
        opened.host.on('move', () => placeView(opened));
        placeView(opened);
        await site.capture.attach().catch(() => undefined);
        site.host.show();
      } catch {
        // Never the cause's text: nothing here may carry the proxy password into a message.
        if (site) {
          finished(site, true);
          site.host.close();
        }
        throw suiteError('INTERNAL', 'The review window could not open');
      }
      void site.view.webContents.loadURL(params.url).catch(() => undefined);
    },

    async navigate({ browserId, to }) {
      const site = find(browserId);
      const contents = site.view.webContents;
      if (to === 'back') contents.navigationHistory.goBack();
      else if (to === 'forward') contents.navigationHistory.goForward();
      else if (to === 'reload') contents.reload();
      else {
        covered(site, to.url);
        await contents.loadURL(to.url).catch(() => undefined);
      }
    },

    allow({ browserId, loopback, hosts }) {
      find(browserId).lists = siteLists({ loopback, hosts });
    },

    async capture({ browserId }) {
      const site = find(browserId);
      const contents = site.view.webContents;
      await site.capture.attach().catch(() => undefined);
      const png = fitPng(await contents.capturePage());
      return {
        png,
        url: reportedUrl(contents.getURL()) ?? '',
        title: contents.getTitle().slice(0, 1_024),
        ...site.capture.take(),
      };
    },

    async overlay(params) {
      const site = find(params.browserId);
      if ('off' in params) site.overlay.off();
      else await site.overlay.show(params);
    },

    close({ browserId }) {
      find(browserId).host.close();
    },

    closeAll() {
      // Electron emits `closed` later, when the next core may listen: each window ends here, unreported.
      for (const site of [...sites.values()]) {
        finished(site, true);
        site.host.close();
      }
    },

    isReviewSite: (contents) => siteContents.has(contents),

    listen(next) {
      emit = next;
      return () => {
        if (emit === next) emit = null;
      };
    },
  };
}
