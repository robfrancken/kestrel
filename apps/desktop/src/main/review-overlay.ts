import type { BrowserWindow, BrowserWindowConstructorOptions, NativeImage, WebContentsView } from 'electron';

import type { EvidenceMime, OverlayBlend } from '@suite/contracts';

import { OVERLAY_CHANNELS, type OverlayImage } from '../overlay/message';
import { OVERLAY_URL } from '../overlay/page';

// A design mock-up over the running site (review Phase 3 plan §3.2.2, REVIEW-20). It is a child window of the review
// window: frameless, transparent, never focused, click-through, its bounds following the site view's. It loads only
// {brand}'s overlay page, and its preload only receives `set`, `offset` and `backdrop`. With `follow`, the image moves
// with the page's scroll, read 20 times a second in an isolated world main created, so the page can't fake its
// position. CSS can't blend one window with another, so Difference draws the image over a capture of the site view,
// taken at once and then 4 times a second while it is shown: the capture stays in main and the overlay page, and the
// site never sees the mock-up. Hidden, the image keeps its place, and nothing is followed or captured.

const FOLLOW_MS = 50;
const BACKDROP_MS = 250;
const BACKDROP_QUALITY = 90;

export interface OverlayDeps {
  host: BrowserWindow;
  view: WebContentsView;
  createWindow(options: BrowserWindowConstructorOptions): BrowserWindow;
  /** The overlay page's preload (out/preload/overlay.js). */
  preload: string;
  readScroll(): Promise<{ x: number; y: number } | null>;
  /** What the site view shows now (its webContents' capturePage). */
  capturePage(): Promise<Pick<NativeImage, 'isEmpty' | 'toJPEG'>>;
  /** Runs `run` every `ms`; returns a function that stops it. */
  every(ms: number, run: () => void): () => void;
}

export interface OverlayParams {
  image: string; // base64, already sniffed and walked by the core
  mime: EvidenceMime;
  opacity: number;
  offset: { x: number; y: number };
  follow: boolean;
  blend: OverlayBlend;
  visible: boolean;
}

export interface SiteOverlay {
  show(params: OverlayParams): Promise<void>;
  /** The review window moved or resized: the overlay covers the site view again. */
  place(): void;
  off(): void;
  close(): void;
}

export function createSiteOverlay(deps: OverlayDeps): SiteOverlay {
  let window: BrowserWindow | null = null;
  let stopFollowing: (() => void) | null = null;
  let stopCapturing: (() => void) | null = null;

  function place(): void {
    if (!window || window.isDestroyed()) return;
    const content = deps.host.getContentBounds();
    const view = deps.view.getBounds();
    window.setBounds({
      x: content.x + view.x,
      y: content.y + view.y,
      width: view.width,
      height: view.height,
    });
  }

  async function opened(): Promise<BrowserWindow> {
    if (window && !window.isDestroyed()) return window;
    const created = deps.createWindow({
      parent: deps.host,
      frame: false,
      transparent: true,
      focusable: false,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      webPreferences: {
        preload: deps.preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: false,
        spellcheck: false,
      },
    });
    window = created;
    created.setIgnoreMouseEvents(true);
    await created.loadURL(OVERLAY_URL);
    place();
    created.showInactive();
    return created;
  }

  function follow(target: BrowserWindow, offset: { x: number; y: number }): void {
    let last: string | null = null;
    let reading = false;
    stopFollowing = deps.every(FOLLOW_MS, () => {
      if (reading) return;
      reading = true;
      void deps
        .readScroll()
        .then((scroll) => {
          if (!scroll || target.isDestroyed()) return;
          const position = { x: offset.x - scroll.x, y: offset.y - scroll.y };
          const key = `${position.x},${position.y}`;
          if (key === last) return;
          last = key;
          target.webContents.send(OVERLAY_CHANNELS.offset, position);
        })
        .finally(() => (reading = false));
    });
  }

  function backdrop(target: BrowserWindow): void {
    let reading = false;
    const take = (): void => {
      if (reading) return;
      reading = true;
      void deps
        .capturePage()
        .then((image) => {
          if (image.isEmpty() || target.isDestroyed()) return;
          const src = `data:image/jpeg;base64,${image.toJPEG(BACKDROP_QUALITY).toString('base64')}`;
          target.webContents.send(OVERLAY_CHANNELS.backdrop, { src });
        })
        .catch(() => undefined)
        .finally(() => (reading = false));
    };
    take();
    stopCapturing = deps.every(BACKDROP_MS, take);
  }

  function stopTimers(): void {
    stopFollowing?.();
    stopFollowing = null;
    stopCapturing?.();
    stopCapturing = null;
  }

  function off(): void {
    stopTimers();
    if (window && !window.isDestroyed()) window.close();
    window = null;
  }

  return {
    async show(params) {
      stopTimers();
      const target = await opened();
      const frame: OverlayImage = {
        src: `data:${params.mime};base64,${params.image}`,
        opacity: params.opacity,
        x: params.offset.x,
        y: params.offset.y,
        blend: params.blend,
        visible: params.visible,
      };
      target.webContents.send(OVERLAY_CHANNELS.set, frame);
      if (!params.visible) return;
      if (params.follow) follow(target, params.offset);
      if (params.blend === 'difference') backdrop(target);
    },
    place,
    off,
    close: off,
  };
}
