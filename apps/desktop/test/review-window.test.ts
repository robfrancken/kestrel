import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { MainMethods } from '@suite/contracts';
import { createMainClient, createMemoryPair } from '@suite/rpc';

import { onInvoke, onMessage } from '../src/main/ipc';
import { serveMainRpc } from '../src/main/main-rpc';
import { createReviewWindows, type ReviewWindows } from '../src/main/review-window';
import { hardenContents } from '../src/main/security';
import {
  asContents,
  electronEvent,
  FakeContents,
  fakeElectron,
  type FakeSession,
  type FakeView,
} from './review-fakes';

// The review window (review Phase 3 plan §3.1, PR 7, review focus 1): main shows a site it didn't write in a sandboxed
// view with its own in-memory partition and no preload. Every request goes through the core's proxy, answered with the
// window's credentials, and main's filter cancels what the window's lists don't cover, the dev server's origin and the
// app's pages; every permission is denied. Electron's objects are faked, as egress.test.ts fakes sessions.

const ipc = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  external: [] as string[],
}));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
      ipc.handlers.set(channel, handler),
    on: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
      ipc.handlers.set(channel, handler),
  },
  shell: { openExternal: (url: string) => Promise.resolve(void ipc.external.push(url)) },
}));

type OpenParams = MainMethods['main.reviewWindow.open']['params'];
type Change = { browserId: string; reason: string; url?: string; host?: string; port?: number };

const PASSWORD = 'A'.repeat(43);
const OPEN: OpenParams = {
  browserId: 'b1',
  ownerWindowId: 'w1',
  title: 'acme/shop #128',
  url: 'http://pr-128.shop.localhost:8180/',
  proxy: { port: 54_321, username: 'u1', password: PASSWORD },
  loopback: ['pr-128.shop.localhost:8180'],
  hosts: [{ host: 'cdn.example.com', port: 443 }],
};

let fake: ReturnType<typeof fakeElectron>;
let windows: ReviewWindows;
let changes: Change[];
let clock: number;

function start(options: { platform?: NodeJS.Platform; devServerUrl?: string | null } = {}): void {
  fake = fakeElectron();
  changes = [];
  clock = 1_000_000;
  windows = createReviewWindows({
    electron: fake.electron,
    devServerUrl: options.devServerUrl === undefined ? 'http://localhost:5173/' : options.devServerUrl,
    overlayPreload: '/app/out/preload/overlay.js',
    platform: options.platform ?? 'darwin',
    windowTitle: (title) => `${title} · Review window`,
    now: () => clock,
  });
  windows.listen((change) => changes.push(change));
}

async function open(params: Partial<OpenParams> = {}) {
  await windows.open({ ...OPEN, ...params });
  const view = fake.views.at(-1) as FakeView;
  const session = fake.sessions.get(`review-${params.browserId ?? OPEN.browserId}`) as FakeSession;
  return { view, site: view.webContents, session, host: fake.windows.at(-1)! };
}

beforeEach(() => start());

describe('the site view', () => {
  it('opens the site in its own in-memory partition, sandboxed, with no preload, beside the app window', async () => {
    const { view, site, session, host } = await open();
    expect([...fake.sessions.keys()]).toEqual(['review-b1']);
    expect(view.options.webPreferences).toEqual({
      partition: 'review-b1',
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
    });
    expect(view.options.webPreferences).not.toHaveProperty('preload');
    expect(host.options).toMatchObject({ title: 'acme/shop #128 · Review window', x: 88, y: 88 });
    expect(host.options).not.toHaveProperty('parent');
    expect(host.options.webPreferences).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      devTools: false,
    });
    expect(host.children).toEqual([view]);
    expect(session.proxy).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'http=127.0.0.1:54321;https=127.0.0.1:54321',
      proxyBypassRules: '<-loopback>',
    });
    expect(site.rtcPolicy).toBe('disable_non_proxied_udp');
    expect(site.loaded).toEqual(['about:blank', 'http://pr-128.shop.localhost:8180/']);
    expect(windows.isReviewSite(asContents(site))).toBe(true);
    expect(windows.isReviewSite(asContents(host.webContents))).toBe(false);
  });

  // Dev run of 2026-11-15 (REVIEW-18, REVIEW-20): a view that has loaded nothing answers no DevTools Protocol command
  // (Electron 44), as its fake doesn't either, so capture attaching before the site loaded kept open from returning.
  it('gives the view a blank document before capture attaches, then loads the site, and shows the window', async () => {
    const { site, host } = await open();
    expect(site.loaded).toEqual(['about:blank', OPEN.url]);
    expect(site.debugger.attached).toBe(true);
    expect(site.debugger.commands.map((command) => command.method)).toEqual([
      'Runtime.enable',
      'Log.enable',
      'Network.enable',
    ]);
    expect(host.shown).toBe(true);
  });

  it('refuses a second window with the same id, and a URL its lists don’t cover', async () => {
    await open();
    await expect(windows.open(OPEN)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      windows.open({ ...OPEN, browserId: 'b2', url: 'https://elsewhere.example/' }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(fake.sessions.has('review-b2')).toBe(false);
  });

  it('denies every permission, device and screen share, and turns the spell checker off', async () => {
    const { site, session } = await open();
    for (const permission of [
      'media',
      'geolocation',
      'notifications',
      'clipboard-read',
      'midi',
      'fullscreen',
      'hid',
    ]) {
      const granted = vi.fn();
      session.permissionRequest?.(site, permission, granted);
      expect(granted, permission).toHaveBeenCalledWith(false);
      expect(session.permissionCheck?.(site, permission), permission).toBe(false);
    }
    expect(session.devicePermission?.({ deviceType: 'usb' })).toBe(false);
    const streams = vi.fn();
    session.displayMedia?.({}, streams);
    expect(streams).toHaveBeenCalledWith({});
    expect(session.spellcheck).toBe(false);

    for (const [emitter, name] of [
      [session, 'select-hid-device'],
      [session, 'select-usb-device'],
      [site, 'select-bluetooth-device'],
    ] as const) {
      const event = electronEvent();
      const choose = vi.fn();
      emitter.emit(name, event, name === 'select-bluetooth-device' ? [] : { deviceList: [] }, choose);
      expect(event.defaultPrevented, name).toBe(true);
      expect(choose, name).toHaveBeenCalledTimes(1);
      expect(choose.mock.calls[0]?.[0] ?? '', name).toBe('');
    }
    const serial = electronEvent();
    const port = vi.fn();
    session.emit('select-serial-port', serial, [], site, port);
    expect(serial.defaultPrevented).toBe(true);
    expect(port).toHaveBeenCalledWith('');
  });

  it('answers only its proxy’s challenge with the window’s credentials, and cancels a site’s own', async () => {
    const { site } = await open();
    const login = (authInfo: object) => {
      const event = electronEvent();
      const callback = vi.fn();
      site.emit('login', event, { url: 'https://cdn.example.com/' }, authInfo, callback);
      expect(event.defaultPrevented).toBe(true);
      return callback;
    };
    expect(
      login({ isProxy: true, host: '127.0.0.1', port: 54_321, scheme: 'basic', realm: 'r' }),
    ).toHaveBeenCalledWith('u1', PASSWORD);
    expect(
      login({ isProxy: true, host: '127.0.0.1', port: 9_999, scheme: 'basic', realm: 'r' }),
    ).toHaveBeenCalledWith();
    expect(
      login({ isProxy: false, host: 'cdn.example.com', port: 443, scheme: 'basic', realm: 'r' }),
    ).toHaveBeenCalledWith();
    expect(changes).toEqual([{ browserId: 'b1', reason: 'blocked', host: 'cdn.example.com', port: 443 }]);
  });

  it('answers its proxy at most ten times, so a proxy that keeps refusing can’t loop it', async () => {
    const { site } = await open();
    const answers = Array.from({ length: 12 }, () => {
      const callback = vi.fn();
      site.emit('login', electronEvent(), {}, { isProxy: true, host: '127.0.0.1', port: 54_321 }, callback);
      return callback.mock.calls[0]?.length ?? -1;
    });
    expect(answers).toEqual([...Array<number>(10).fill(2), 0, 0]);
  });

  it('refuses a certificate the system doesn’t trust, explicitly', async () => {
    const { site } = await open();
    const event = electronEvent();
    const trust = vi.fn();
    site.emit(
      'certificate-error',
      event,
      'https://cdn.example.com/',
      'net::ERR_CERT_AUTHORITY_INVALID',
      {},
      trust,
    );
    expect(event.defaultPrevented).toBe(true);
    expect(trust).toHaveBeenCalledWith(false);
  });

  it('never offers a client certificate, and lets the window leave a page that asks to stay', async () => {
    const { site } = await open();
    const certificate = electronEvent();
    const choose = vi.fn();
    site.emit(
      'select-client-certificate',
      certificate,
      'https://cdn.example.com/',
      [{ subjectName: 'me' }],
      choose,
    );
    expect(certificate.defaultPrevented).toBe(true);
    expect(choose).toHaveBeenCalledWith();
    const unload = electronEvent();
    site.emit('will-prevent-unload', unload);
    expect(unload.defaultPrevented).toBe(true);
  });

  it('cancels a download, with a notice', async () => {
    const { session } = await open();
    const event = electronEvent();
    session.emit('will-download', event, { getURL: () => 'https://cdn.example.com/file.zip' });
    expect(event.defaultPrevented).toBe(true);
    expect(changes).toEqual([{ browserId: 'b1', reason: 'blocked', host: 'cdn.example.com', port: 443 }]);
  });
});

describe('the request filter', () => {
  it('passes the window’s loopback origins, its hosts over https, data: and blob:, and cancels the rest', async () => {
    const { session } = await open();
    for (const url of [
      'http://pr-128.shop.localhost:8180/app.js',
      'ws://pr-128.shop.localhost:8180/socket',
      'https://cdn.example.com/lib.js',
      'wss://cdn.example.com/live',
      'data:image/png;base64,AAAA',
      'blob:http://pr-128.shop.localhost:8180/5d1c',
    ])
      expect(session.request(url), url).toBe(true);
    for (const url of [
      'http://cdn.example.com/lib.js',
      'https://cdn.example.com:8443/lib.js',
      'http://localhost:3306/',
      'http://mail.localhost:8025/',
      'http://127.0.0.1:8180/',
      'http://169.254.169.254/latest/meta-data',
      'https://api.github.com/user',
      'file:///etc/passwd',
      'chrome://settings',
      'devtools://devtools/bundled/inspector.html',
      'chrome-extension://abc/x.js',
      'not a url',
    ])
      expect(session.request(url), url).toBe(false);
  });

  it('refuses the dev server’s origin by any loopback name, even when the window lists it', async () => {
    await expect(
      windows.open({ ...OPEN, url: 'http://localhost:5173/', loopback: ['localhost:5173'] }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    const listed = await open({ loopback: [...OPEN.loopback, '127.0.0.1:5173', 'pr-1.shop.localhost:5173'] });
    expect(listed.session.request('http://127.0.0.1:5173/src/main.ts')).toBe(false);
    expect(listed.session.request('http://pr-1.shop.localhost:5173/')).toBe(false);
  });

  it('lets the site’s DevTools front end load its own pages, and nothing else', async () => {
    const { session, site } = await open();
    const devtools = new FakeContents();
    expect(session.request('devtools://devtools/bundled/inspector.html', devtools.id)).toBe(true);
    expect(session.request('devtools://devtools/bundled/inspector.html', site.id)).toBe(false);
    expect(session.request('https://api.github.com/', devtools.id)).toBe(false);
  });

  it('follows the window’s lists as the tester allows hosts', async () => {
    const { session } = await open();
    windows.allow({ browserId: 'b1', loopback: [...OPEN.loopback, 'mail.localhost:8025'], hosts: [] });
    expect(session.request('http://mail.localhost:8025/')).toBe(true);
    expect(session.request('https://cdn.example.com/lib.js')).toBe(false);
  });

  it('reports at most ten refused hosts a second per window, so random subdomains can’t flood the core', async () => {
    const { session } = await open();
    for (let n = 0; n < 30; n++) session.request(`https://x${n}.evil.example/`);
    expect(changes).toHaveLength(10);
    clock += 1_001;
    session.request('https://later.evil.example/');
    expect(changes).toHaveLength(11);
  });

  it('reports a refused host and port at most once a second', async () => {
    const { session } = await open();
    session.request('https://api.github.com/a');
    session.request('https://api.github.com/b');
    session.request('http://localhost:3306/');
    expect(changes).toEqual([
      { browserId: 'b1', reason: 'blocked', host: 'api.github.com', port: 443 },
      { browserId: 'b1', reason: 'blocked', host: 'localhost', port: 3306 },
    ]);
    clock += 1_001;
    session.request('https://api.github.com/c');
    expect(changes).toHaveLength(3);
  });
});

describe('navigation', () => {
  /** Fires `name` on the site as Electron would; true when it may go ahead. */
  const navigate = (site: FakeContents, name: string, url: string, isMainFrame = true): boolean => {
    const event = electronEvent({ url, isMainFrame });
    site.emit(name, event);
    return !event.defaultPrevented;
  };

  it('goes only where the window’s lists cover, in any frame and through any redirect', async () => {
    const { site } = await open();
    for (const name of ['will-frame-navigate', 'will-redirect']) {
      expect(navigate(site, name, 'https://cdn.example.com/page'), name).toBe(true);
      expect(navigate(site, name, 'https://evil.example/'), name).toBe(false);
      expect(navigate(site, name, 'file:///Applications/'), name).toBe(false);
      expect(navigate(site, name, 'http://localhost:5173/'), name).toBe(false);
      expect(navigate(site, name, 'javascript:alert(1)'), name).toBe(false);
    }
    expect(navigate(site, 'will-frame-navigate', 'about:blank', false)).toBe(true);
    expect(navigate(site, 'will-frame-navigate', 'about:srcdoc', false)).toBe(true);
    expect(navigate(site, 'will-frame-navigate', 'about:blank', true)).toBe(false);
    expect(changes).toContainEqual({ browserId: 'b1', reason: 'blocked', host: 'evil.example', port: 443 });
  });

  it('opens a covered popup in the same view, and offers anything else https to the browser', async () => {
    const { site } = await open();
    expect(site.openHandler?.({ url: 'https://cdn.example.com/docs' })).toEqual({ action: 'deny' });
    expect(site.loaded.at(-1)).toBe('https://cdn.example.com/docs');
    expect(site.openHandler?.({ url: 'https://user:pass@docs.example.org/guide#top' })).toEqual({
      action: 'deny',
    });
    expect(site.openHandler?.({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' });
    expect(site.loaded).toHaveLength(3);
    expect(changes).toEqual([
      {
        browserId: 'b1',
        reason: 'blocked',
        host: 'docs.example.org',
        port: 443,
        url: 'https://docs.example.org/guide',
      },
    ]);
  });

  it('refuses a webview', async () => {
    const { site } = await open();
    const event = electronEvent();
    site.emit('will-attach-webview', event, {}, {});
    expect(event.defaultPrevented).toBe(true);
  });

  it('drives the view for the core: a covered URL, back, forward and reload', async () => {
    const { site } = await open();
    await windows.navigate({ browserId: 'b1', to: { url: 'https://cdn.example.com/x' } });
    await expect(
      windows.navigate({ browserId: 'b1', to: { url: 'https://evil.example/' } }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await windows.navigate({ browserId: 'b1', to: 'back' });
    await windows.navigate({ browserId: 'b1', to: 'forward' });
    await windows.navigate({ browserId: 'b1', to: 'reload' });
    expect(site.loaded).toEqual(['about:blank', OPEN.url, 'https://cdn.example.com/x']);
    expect(site.history).toEqual({ back: 1, forward: 1, reload: 1 });
  });
});

describe('what main reports', () => {
  it('reports where the site went, without its user name, password or fragment, cut to 2,048 characters', async () => {
    const { site } = await open();
    site.emit('did-navigate', electronEvent(), 'https://me:secret@cdn.example.com/a?q=1#token=x');
    site.emit('did-navigate-in-page', electronEvent(), 'https://cdn.example.com/b', true);
    site.emit('did-navigate-in-page', electronEvent(), 'https://cdn.example.com/frame', false);
    site.emit('did-navigate', electronEvent(), `https://cdn.example.com/${'a'.repeat(3_000)}`);
    site.emit('did-navigate', electronEvent(), 'about:blank');
    expect(changes.map(({ url }) => url)).toEqual([
      'https://cdn.example.com/a?q=1',
      'https://cdn.example.com/b',
      `https://cdn.example.com/${'a'.repeat(2_048 - 'https://cdn.example.com/'.length)}`,
      undefined,
    ]);
    expect(changes.every((change) => change.reason === 'navigated')).toBe(true);
  });

  it('reports a crash or a hang with no URL', async () => {
    const { site } = await open();
    site.url = 'https://cdn.example.com/secret';
    site.emit('render-process-gone', electronEvent(), { reason: 'crashed', exitCode: 1 });
    site.emit('unresponsive', electronEvent());
    expect(changes).toEqual([
      { browserId: 'b1', reason: 'crashed' },
      { browserId: 'b1', reason: 'crashed' },
    ]);
  });

  it('asks for a capture on ⇧⌘S (Ctrl+Shift+S off macOS), and opens the site’s DevTools on F12', async () => {
    const press = (site: FakeContents, input: object): boolean => {
      const event = electronEvent();
      site.emit('before-input-event', event, { type: 'keyDown', isAutoRepeat: false, ...input });
      return event.defaultPrevented;
    };
    const mac = await open();
    expect(press(mac.site, { key: 'S', shift: true, meta: true, control: false, alt: false })).toBe(true);
    expect(press(mac.site, { key: 's', shift: true, meta: false, control: true, alt: false })).toBe(false);
    expect(press(mac.site, { key: 'F12', shift: false, meta: false, control: false, alt: false })).toBe(true);
    expect(mac.site.devToolsMode).toBe('detach');
    expect(changes).toEqual([{ browserId: 'b1', reason: 'captureRequested' }]);

    start({ platform: 'linux' });
    const linux = await open();
    expect(press(linux.site, { key: 's', shift: true, meta: false, control: true, alt: false })).toBe(true);
    expect(changes).toEqual([{ browserId: 'b1', reason: 'captureRequested' }]);
  });

  it('never puts the proxy password in a report or an error', async () => {
    const { site } = await open();
    site.emit(
      'login',
      electronEvent(),
      {},
      { isProxy: true, host: '127.0.0.1', port: 54_321 },
      () => undefined,
    );
    const failing = fakeElectron();
    failing.electron.fromPartition = () => {
      throw new Error('no session');
    };
    const broken = createReviewWindows({
      electron: failing.electron,
      devServerUrl: null,
      overlayPreload: '',
      platform: 'darwin',
      windowTitle: (title) => title,
    });
    const error = await broken.open(OPEN).catch((caught: unknown) => caught);
    expect(JSON.stringify([changes, String(error), (error as Error).stack])).not.toContain(PASSWORD);
  });
});

describe('main.reviewWindow.*', () => {
  it('lets the core drive the window, and tells that core what happens in it', async () => {
    const [coreSide, mainSide] = createMemoryPair();
    const stop = serveMainRpc(mainSide, {} as never, { ledger: () => [] }, undefined, undefined, windows);
    const main = createMainClient(coreSide);
    const heard: unknown[] = [];
    main.on('main.reviewWindow.changed', (change) => heard.push(change));
    await main.main.reviewWindow.open(OPEN);
    const site = fake.views[0]!.webContents;
    site.emit('did-navigate', electronEvent(), 'https://cdn.example.com/next');
    await vi.waitFor(() =>
      expect(heard).toEqual([{ browserId: 'b1', reason: 'navigated', url: 'https://cdn.example.com/next' }]),
    );
    const capture = await main.main.reviewWindow.capture({ browserId: 'b1' });
    expect(capture).toMatchObject({ title: 'Shop', console: [], network: [] });
    await main.main.reviewWindow.close({ browserId: 'b1' });
    await expect(main.main.reviewWindow.close({ browserId: 'b1' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    main.close();
    stop();
  });

  it('answers UNSUPPORTED without the review window', async () => {
    const [coreSide, mainSide] = createMemoryPair();
    const stop = serveMainRpc(mainSide, {} as never, { ledger: () => [] });
    const main = createMainClient(coreSide);
    await expect(main.main.reviewWindow.open(OPEN)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    main.close();
    stop();
  });
});

describe('the base beside the branch (review Phase 3 plan §3.6)', () => {
  const BASE = 'http://pr-128-base.shop.localhost:8180/';
  const LOGIN = 'http://pr-128.shop.localhost:8180/dev/login/admin?signature=s3cret';
  const sideBySide = async () => {
    await windows.open({
      ...OPEN,
      url: LOGIN,
      base: { url: BASE },
      loopback: ['pr-128.shop.localhost:8180', 'pr-128-base.shop.localhost:8180'],
    });
    const [branch, base] = fake.views.slice(-2) as [FakeView, FakeView];
    return { branch, base, host: fake.windows.at(-1)! };
  };

  it('shows each site in a partition of its own, guarded alike, the base on the left', async () => {
    const { branch, base, host } = await sideBySide();
    expect([...fake.sessions.keys()]).toEqual(['review-b1', 'review-b1-base']);
    expect(branch.options.webPreferences).toMatchObject({ partition: 'review-b1', sandbox: true });
    expect(base.options.webPreferences).toMatchObject({ partition: 'review-b1-base', sandbox: true });
    expect(base.options.webPreferences).not.toHaveProperty('preload');
    expect(fake.sessions.get('review-b1-base')!.proxy).toMatchObject({ mode: 'fixed_servers' });
    expect(host.children).toEqual([branch, base]);
    expect(base.bounds).toEqual({ x: 0, y: 0, width: 600, height: 772 });
    expect(branch.bounds).toEqual({ x: 600, y: 0, width: 600, height: 772 });
    expect(branch.webContents.loaded).toEqual(['about:blank', LOGIN]);
    expect(base.webContents.loaded).toEqual(['about:blank', BASE]);
    expect(windows.isReviewSite(asContents(base.webContents))).toBe(true);
  });

  it('refuses a base its lists don’t cover', async () => {
    await expect(
      windows.open({ ...OPEN, base: { url: 'https://elsewhere.example/' } }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(fake.sessions.size).toBe(0);
  });

  it('says which view each navigation was in', async () => {
    const { branch, base } = await sideBySide();
    base.webContents.emit('did-navigate', electronEvent(), 'http://pr-128-base.shop.localhost:8180/orders');
    branch.webContents.emit('did-navigate', electronEvent(), 'http://pr-128.shop.localhost:8180/cart');
    expect(changes.filter((c) => c.reason === 'navigated')).toEqual([
      {
        browserId: 'b1',
        reason: 'navigated',
        url: 'http://pr-128-base.shop.localhost:8180/orders',
        side: 'base',
      },
      { browserId: 'b1', reason: 'navigated', url: 'http://pr-128.shop.localhost:8180/cart', side: 'branch' },
    ]);
  });

  it('syncs the other view to the same path and query on its own origin, either way', async () => {
    const { branch, base } = await sideBySide();
    branch.webContents.url = 'http://pr-128.shop.localhost:8180/orders?page=2#top';
    await windows.sync({ browserId: 'b1', from: 'branch' });
    expect(base.webContents.loaded.at(-1)).toBe('http://pr-128-base.shop.localhost:8180/orders?page=2');
    base.webContents.url = 'http://pr-128-base.shop.localhost:8180/settings';
    await windows.sync({ browserId: 'b1', from: 'base' });
    expect(branch.webContents.loaded.at(-1)).toBe('http://pr-128.shop.localhost:8180/settings');
    await open({ browserId: 'b2' });
    await expect(windows.sync({ browserId: 'b2', from: 'branch' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('captures the view a side names, the branch’s by default', async () => {
    const { branch, base } = await sideBySide();
    branch.webContents.url = 'http://pr-128.shop.localhost:8180/cart';
    base.webContents.url = 'http://pr-128-base.shop.localhost:8180/cart';
    expect((await windows.capture({ browserId: 'b1', side: 'base' })).url).toBe(base.webContents.url);
    expect((await windows.capture({ browserId: 'b1' })).url).toBe(branch.webContents.url);
    await open({ browserId: 'b2' });
    await expect(windows.capture({ browserId: 'b2', side: 'base' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('clears both partitions when the window closes', async () => {
    const { branch, base, host } = await sideBySide();
    host.close();
    expect(branch.webContents.closed && base.webContents.closed).toBe(true);
    await vi.waitFor(() => {
      expect(fake.sessions.get('review-b1')!.cleared).toContain('storage');
      expect(fake.sessions.get('review-b1-base')!.cleared).toContain('storage');
    });
  });
});

describe('closing', () => {
  it('clears the partition, closes the site, takes the filter off and reports it once', async () => {
    const { site, session, host } = await open();
    windows.close({ browserId: 'b1' });
    await vi.waitFor(() => expect(session.cleared).toEqual(['storage', 'cache', 'auth', 'connections']));
    expect(site.closed).toBe(true);
    expect(session.filter).toBeNull();
    expect(host.destroyed).toBe(true);
    expect(changes).toEqual([{ browserId: 'b1', reason: 'closed' }]);
    expect(windows.isReviewSite(asContents(site))).toBe(false);
  });

  it('reports a window the tester closed, and answers NOT_FOUND for it after', async () => {
    const { host } = await open();
    host.close();
    expect(changes).toEqual([{ browserId: 'b1', reason: 'closed' }]);
    expect(() => windows.close({ browserId: 'b1' })).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    await expect(windows.capture({ browserId: 'b1' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(windows.navigate({ browserId: 'b1', to: 'reload' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('closes every window when the core goes, reporting nothing to the next core', async () => {
    await open();
    await open({ browserId: 'b2' });
    // Electron emits `closed` later: by then the next core listens.
    for (const window of fake.windows) {
      const close = window.close.bind(window);
      window.close = () => void setTimeout(close);
    }
    const stop = windows.listen((change) => changes.push(change));
    stop();
    windows.closeAll();
    const next: unknown[] = [];
    windows.listen((change) => next.push(change));
    await vi.waitFor(() => expect(fake.windows.every((window) => window.destroyed)).toBe(true));
    expect([...changes, ...next]).toEqual([]);
    expect(fake.views.every((view) => view.webContents.closed)).toBe(true);
  });
});

describe('hardening', () => {
  /** A contents with hardenWebContents' handlers, as `web-contents-created` installs them. */
  function hardened(contents: FakeContents) {
    hardenContents(asContents(contents), windows.isReviewSite);
    const navigation = electronEvent({ url: 'https://evil.example/' });
    contents.emit('will-navigate', navigation);
    const webview = electronEvent();
    contents.emit('will-attach-webview', webview, {}, {});
    return {
      navigates: !navigation.defaultPrevented,
      attachesWebview: !webview.defaultPrevented,
      popup: contents.openHandler?.({ url: 'https://evil.example/' }),
    };
  }

  it('keeps refusing navigation, popups and webviews for the DevTools front end and every other contents', async () => {
    const { site } = await open();
    site.openDevTools({ mode: 'detach' });
    const devtools = new FakeContents();
    expect(windows.isReviewSite(asContents(devtools))).toBe(false);
    expect(hardened(devtools)).toEqual({
      navigates: false,
      attachesWebview: false,
      popup: { action: 'deny' },
    });
    expect(hardened(fake.windows[0]!.webContents)).toEqual({
      navigates: false,
      attachesWebview: false,
      popup: { action: 'deny' },
    });
    // As from any app contents, an https popup goes to the system browser, never into a window.
    expect(ipc.external).toEqual(['https://evil.example/', 'https://evil.example/']);
  });

  it('leaves the site view’s navigation to the review window’s own handlers, and still refuses its webviews', async () => {
    const { site } = await open();
    ipc.external.length = 0;
    expect(hardened(site)).toEqual({ navigates: true, attachesWebview: false, popup: { action: 'deny' } });
    // Nor does the site send one to the system browser: only the tester's Open in browser does.
    expect(ipc.external).toEqual([]);
  });

  it('gives the site’s sender no IPC: it isn’t an app window', async () => {
    const { site } = await open();
    // The window manager knows only app windows; the review window and its view were never added to it.
    const deps = { windowFor: () => null };
    const invoked = vi.fn();
    const messaged = vi.fn();
    onInvoke(deps, 'suite:test-invoke', invoked);
    onMessage(deps, 'suite:test-message', messaged);
    expect(() => ipc.handlers.get('suite:test-invoke')?.({ sender: site })).toThrow('Unknown sender');
    ipc.handlers.get('suite:test-message')?.({ sender: site });
    expect(invoked).not.toHaveBeenCalled();
    expect(messaged).not.toHaveBeenCalled();
  });
});
