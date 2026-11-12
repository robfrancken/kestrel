import type { BrowserWindow, WebContentsView } from 'electron';
import { describe, expect, it } from 'vitest';

import { OVERLAY_CHANNELS, readOverlayImage, readOverlayOffset } from '../src/overlay/message';
import { OVERLAY_CSP } from '../src/overlay/page';
import { createSiteOverlay } from '../src/main/review-overlay';
import { FakeView, FakeWindow } from './review-fakes';

// A design mock-up over the running site (review Phase 3 plan §3.2.2, REVIEW-20): a click-through child window of the
// review window, over the site view, showing only {brand}'s own page (its CSP: data: images, inline styles, nothing
// else) through a preload that only receives `set` and `offset` from main. With `follow`, it keeps the image aligned
// with the page as it scrolls, the position read in an isolated world main creates.

const IMAGE = 'iVBORw0KGgo=';

function world(scroll: { x: number; y: number } | null = { x: 0, y: 0 }) {
  const host = new FakeWindow({});
  const view = new FakeView({});
  view.bounds = { x: 0, y: 0, width: 1200, height: 772 };
  const made: FakeWindow[] = [];
  let tick: (() => void) | null = null;
  const position = { scroll };
  const overlay = createSiteOverlay({
    host: host as unknown as BrowserWindow,
    view: view as unknown as WebContentsView,
    createWindow: (options) => {
      const window = new FakeWindow(options);
      made.push(window);
      return window as unknown as BrowserWindow;
    },
    preload: '/app/out/preload/overlay.js',
    readScroll: () => Promise.resolve(position.scroll),
    every: (ms, run) => {
      expect(ms).toBe(50);
      tick = run;
      return () => (tick = null);
    },
  });
  return {
    host,
    view,
    overlay,
    made,
    position,
    tick: async () => {
      tick?.();
      await new Promise((resolve) => setImmediate(resolve));
    },
    ticking: () => tick !== null,
  };
}

const SHOW = {
  image: IMAGE,
  mime: 'image/png',
  opacity: 0.5,
  offset: { x: 10, y: -20 },
  follow: false,
  blend: 'normal',
  visible: true,
} as const;

describe('the overlay window', () => {
  it('is a click-through child of the review window over the site view, with only the bundled page and its preload', async () => {
    const w = world();
    await w.overlay.show(SHOW);
    const [window] = w.made;
    expect(window?.options).toMatchObject({
      parent: w.host,
      frame: false,
      transparent: true,
      focusable: false,
      hasShadow: false,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      show: false,
      webPreferences: {
        preload: '/app/out/preload/overlay.js',
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: false,
        spellcheck: false,
      },
    });
    expect(window?.ignoresMouse).toBe(true);
    expect(window?.shown).toBe(true);
    expect(window?.bounds).toEqual({ x: 100, y: 108, width: 1200, height: 772 });
    const page = decodeURIComponent(
      window?.webContents.loaded[0]?.replace(/^data:text\/html;charset=utf-8,/, '') ?? '',
    );
    expect(page).toContain(`content="${OVERLAY_CSP}"`);
    expect(page).not.toMatch(/<script/i);
    expect(window?.webContents.sent).toEqual([
      {
        channel: OVERLAY_CHANNELS.set,
        payload: { src: `data:image/png;base64,${IMAGE}`, opacity: 0.5, x: 10, y: -20 },
      },
    ]);
  });

  it('has the CSP the plan sets: data: images and inline styles, nothing else', () => {
    expect(OVERLAY_CSP).toBe("default-src 'none'; img-src data:; style-src 'unsafe-inline'");
  });

  it('follows the view as the review window moves and resizes', async () => {
    const w = world();
    await w.overlay.show(SHOW);
    w.host.bounds = { x: 300, y: 200, width: 900, height: 700 };
    w.view.bounds = { x: 0, y: 0, width: 900, height: 672 };
    w.overlay.place();
    expect(w.made[0]?.bounds).toEqual({ x: 300, y: 228, width: 900, height: 672 });
  });

  it('keeps the image aligned with the page as it scrolls, 20 times a second, sending only changes', async () => {
    const w = world({ x: 0, y: 640 });
    await w.overlay.show({ ...SHOW, follow: true });
    await w.tick();
    await w.tick();
    w.position.scroll = null;
    await w.tick();
    w.position.scroll = { x: 5, y: 0 };
    await w.tick();
    expect(w.made[0]?.webContents.sent.slice(1)).toEqual([
      { channel: OVERLAY_CHANNELS.offset, payload: { x: 10, y: -660 } },
      { channel: OVERLAY_CHANNELS.offset, payload: { x: 5, y: -20 } },
    ]);
  });

  it('reuses its window for a new image, and stops following when told not to', async () => {
    const w = world();
    await w.overlay.show({ ...SHOW, follow: true });
    expect(w.ticking()).toBe(true);
    await w.overlay.show({ ...SHOW, opacity: 0.9 });
    expect(w.made).toHaveLength(1);
    expect(w.ticking()).toBe(false);
  });

  it('closes when turned off, and again on close', async () => {
    const w = world();
    await w.overlay.show({ ...SHOW, follow: true });
    w.overlay.off();
    expect(w.made[0]?.destroyed).toBe(true);
    expect(w.ticking()).toBe(false);
    w.overlay.close();
    await w.overlay.show(SHOW);
    expect(w.made).toHaveLength(2);
  });
});

describe('the preload’s messages', () => {
  it('takes a PNG, JPEG or WebP data URL with an opacity and an offset in range, and nothing else', () => {
    const frame = { src: `data:image/webp;base64,${IMAGE}`, opacity: 0.3, x: -4_096, y: 4_096 };
    expect(readOverlayImage(frame)).toEqual(frame);
    for (const bad of [
      { ...frame, src: 'data:image/svg+xml;base64,PHN2Zz4=' },
      { ...frame, src: 'https://evil.example/x.png' },
      { ...frame, src: `data:image/png;base64,${IMAGE}"><script>` },
      { ...frame, opacity: 1.5 },
      { ...frame, x: Number.NaN },
      { ...frame, y: 5_000 },
      null,
      'data:image/png;base64,AAAA',
    ])
      expect(readOverlayImage(bad)).toBeNull();
  });

  it('takes an offset of two finite numbers', () => {
    expect(readOverlayOffset({ x: 10, y: -660 })).toEqual({ x: 10, y: -660 });
    expect(readOverlayOffset({ x: Infinity, y: 0 })).toBeNull();
    expect(readOverlayOffset({ x: '1', y: 0 })).toBeNull();
  });
});
