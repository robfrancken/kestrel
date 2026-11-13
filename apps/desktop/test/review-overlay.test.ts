import type { BrowserWindow, WebContentsView } from 'electron';
import { describe, expect, it } from 'vitest';

import {
  OVERLAY_CHANNELS,
  readOverlayBackdrop,
  readOverlayImage,
  readOverlayOffset,
} from '../src/overlay/message';
import { OVERLAY_CSP } from '../src/overlay/page';
import { createSiteOverlay } from '../src/main/review-overlay';
import { FakeView, FakeWindow } from './review-fakes';

// A design mock-up over the running site (review Phase 3 plan §3.2.2, REVIEW-20): a click-through child window of the
// review window, over the site view, showing only {brand}'s own page (its CSP: data: images, inline styles, nothing
// else) through a preload that only receives `set`, `offset` and `backdrop` from main. With `follow`, it keeps the image
// aligned with the page as it scrolls, the position read in an isolated world main creates. A separate window can't
// blend with the site under it, so Difference draws the image over a capture of the site view, taken 4 times a second.

const IMAGE = 'iVBORw0KGgo=';

function world(scroll: { x: number; y: number } | null = { x: 0, y: 0 }) {
  const host = new FakeWindow({});
  const view = new FakeView({});
  view.bounds = { x: 0, y: 0, width: 1200, height: 772 };
  const made: FakeWindow[] = [];
  const ticks = new Map<number, () => void>();
  const position = { scroll };
  const site = { captures: 0, empty: false };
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
    capturePage: () => {
      site.captures++;
      return Promise.resolve({
        isEmpty: () => site.empty,
        toJPEG: (quality: number) => Buffer.from(`site ${site.captures} at ${quality}`),
      });
    },
    every: (ms, run) => {
      expect([50, 250]).toContain(ms);
      ticks.set(ms, run);
      return () => ticks.delete(ms);
    },
  });
  return {
    host,
    view,
    overlay,
    made,
    position,
    site,
    /** One scroll read (every 50 ms). */
    tick: async () => {
      ticks.get(50)?.();
      await new Promise((resolve) => setImmediate(resolve));
    },
    ticking: () => ticks.has(50),
    /** One backdrop capture (every 250 ms). */
    capture: async () => {
      ticks.get(250)?.();
      await new Promise((resolve) => setImmediate(resolve));
    },
    capturing: () => ticks.has(250),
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
        payload: {
          src: `data:image/png;base64,${IMAGE}`,
          opacity: 0.5,
          x: 10,
          y: -20,
          blend: 'normal',
          visible: true,
        },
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

  it('draws Difference over a capture of the site, taken at once and 4 times a second, as JPEG', async () => {
    const w = world();
    await w.overlay.show({ ...SHOW, blend: 'difference' });
    expect(w.capturing()).toBe(true);
    await new Promise((resolve) => setImmediate(resolve)); // the capture taken at once
    await w.capture();
    w.site.empty = true;
    await w.capture();
    const backdrop = (n: number) => ({
      channel: OVERLAY_CHANNELS.backdrop,
      payload: { src: `data:image/jpeg;base64,${Buffer.from(`site ${n} at 90`).toString('base64')}` },
    });
    expect(w.made[0]?.webContents.sent.slice(1)).toEqual([backdrop(1), backdrop(2)]);
    // Back to normal: no more captures.
    await w.overlay.show(SHOW);
    expect(w.capturing()).toBe(false);
  });

  it('hides in place: the frame says so, and nothing is followed or captured while it is hidden', async () => {
    const w = world();
    await w.overlay.show({ ...SHOW, follow: true, blend: 'difference', visible: false });
    expect(w.made[0]?.webContents.sent).toEqual([
      {
        channel: OVERLAY_CHANNELS.set,
        payload: {
          src: `data:image/png;base64,${IMAGE}`,
          opacity: 0.5,
          x: 10,
          y: -20,
          blend: 'difference',
          visible: false,
        },
      },
    ]);
    expect(w.made[0]?.destroyed).toBe(false);
    expect(w.ticking()).toBe(false);
    expect(w.capturing()).toBe(false);
    expect(w.site.captures).toBe(0);
    await w.overlay.show({ ...SHOW, follow: true, blend: 'difference' });
    expect(w.made).toHaveLength(1);
    expect(w.ticking()).toBe(true);
    expect(w.capturing()).toBe(true);
  });

  it('closes when turned off, and again on close', async () => {
    const w = world();
    await w.overlay.show({ ...SHOW, follow: true, blend: 'difference' });
    w.overlay.off();
    expect(w.made[0]?.destroyed).toBe(true);
    expect(w.ticking()).toBe(false);
    expect(w.capturing()).toBe(false);
    w.overlay.close();
    await w.overlay.show(SHOW);
    expect(w.made).toHaveLength(2);
  });
});

describe('the preload’s messages', () => {
  it('takes a PNG, JPEG or WebP data URL with an opacity, an offset in range, a blend and visibility, and nothing else', () => {
    const frame = {
      src: `data:image/webp;base64,${IMAGE}`,
      opacity: 0.3,
      x: -4_096,
      y: 4_096,
      blend: 'difference',
      visible: false,
    };
    expect(readOverlayImage(frame)).toEqual(frame);
    for (const bad of [
      { ...frame, src: 'data:image/svg+xml;base64,PHN2Zz4=' },
      { ...frame, src: 'https://evil.example/x.png' },
      { ...frame, src: `data:image/png;base64,${IMAGE}"><script>` },
      { ...frame, opacity: 1.5 },
      { ...frame, x: Number.NaN },
      { ...frame, y: 5_000 },
      { ...frame, blend: 'multiply' },
      { ...frame, visible: 'yes' },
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

  it('takes a backdrop as a JPEG or PNG data URL only', () => {
    const src = `data:image/jpeg;base64,${IMAGE}`;
    expect(readOverlayBackdrop({ src })).toBe(src);
    for (const bad of [{ src: 'https://evil.example/x.jpg' }, { src: `${src}"><b>` }, { src: 1 }, null])
      expect(readOverlayBackdrop(bad)).toBeNull();
  });
});
