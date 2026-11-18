import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Window state in `<dataDir>/windows.json` (spec 01 §8, WP 1.8 item 1). Pure apart from the two file helpers, so
// the parsing and the display fallback are unit-tested without Electron.

export const MIN_WIDTH = 800;
export const MIN_HEIGHT = 500;
export const DEFAULT_WIDTH = 1200;
export const DEFAULT_HEIGHT = 800;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SavedWindow {
  /** UUIDv7, stable across restarts: the key of the window's workspace in the core. */
  id: string;
  /** Normal (unmaximized) bounds. */
  bounds: Rect;
  maximized: boolean;
  fullScreen: boolean;
}

interface WindowStateFile {
  version: 1;
  windows: SavedWindow[];
  /** The last theme background, '#rrggbb' (theming design §10). Files from before theming don't have it. */
  background?: string;
}

const BACKGROUND = /^#[0-9a-f]{6}$/i;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function toRect(value: unknown): Rect | null {
  if (typeof value !== 'object' || value === null) return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(width) || !isFiniteNumber(height))
    return null;
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function toSavedWindow(value: unknown): SavedWindow | null {
  if (typeof value !== 'object' || value === null) return null;
  const entry = value as Record<string, unknown>;
  const bounds = toRect(entry['bounds']);
  if (typeof entry['id'] !== 'string' || entry['id'] === '' || !bounds) return null;
  return {
    id: entry['id'],
    bounds,
    maximized: entry['maximized'] === true,
    fullScreen: entry['fullScreen'] === true,
  };
}

/** The file's top-level object, or null when the text is missing, corrupt or not an object. */
function parseFile(text: string | null): Record<string, unknown> | null {
  if (text === null) return null;
  try {
    const data: unknown = JSON.parse(text);
    return typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** Saved windows from the file's text; a missing or corrupt file, or a bad entry, is skipped rather than fatal. */
export function parseWindowState(text: string | null): SavedWindow[] {
  const data = parseFile(text);
  if (data === null) return [];
  const windows = data['windows'];
  if (!Array.isArray(windows)) return [];
  const seen = new Set<string>();
  const result: SavedWindow[] = [];
  for (const entry of windows) {
    const parsed = toSavedWindow(entry);
    if (parsed && !seen.has(parsed.id)) {
      seen.add(parsed.id);
      result.push(parsed);
    }
  }
  return result;
}

export function readWindowState(file: string): SavedWindow[] {
  return parseWindowState(readText(file));
}

/** The stored theme background as lower-case '#rrggbb'; null when there is none or it isn't one. */
export function parseWindowBackground(text: string | null): string | null {
  const background = parseFile(text)?.['background'];
  return typeof background === 'string' && BACKGROUND.test(background) ? background.toLowerCase() : null;
}

export function readWindowBackground(file: string): string | null {
  return parseWindowBackground(readText(file));
}

/** Writes atomically (temp file, then rename), so a crash mid-write never leaves a corrupt file. */
export function writeWindowState(file: string, windows: SavedWindow[], background?: string | null): void {
  const data: WindowStateFile = { version: 1, windows, ...(background ? { background } : {}) };
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(temp, file);
}

function overlap(a: Rect, b: Rect): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height : 0;
}

interface DisplayLike {
  workArea: Rect;
}

/**
 * Bounds that are safe to restore: at least the minimum size, and on a connected display. A window less than half
 * visible (its display was removed, or it only shows a sliver) is centred on the primary display instead, shrunk to
 * fit its work area.
 */
export function fitToDisplays(bounds: Rect, displays: DisplayLike[], primary: DisplayLike): Rect {
  const sized = {
    ...bounds,
    width: Math.max(MIN_WIDTH, Math.round(bounds.width)),
    height: Math.max(MIN_HEIGHT, Math.round(bounds.height)),
  };
  const visible = displays.reduce((sum, display) => sum + overlap(sized, display.workArea), 0);
  if (visible >= (sized.width * sized.height) / 2) return sized;
  const area = primary.workArea;
  const width = Math.max(MIN_WIDTH, Math.min(sized.width, area.width));
  const height = Math.max(MIN_HEIGHT, Math.min(sized.height, area.height));
  return {
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + Math.round((area.height - height) / 2),
    width,
    height,
  };
}

/** How far down and right of the window it was opened from a new window opens. */
const CASCADE = 22;

/**
 * Where a new window opens (hunt 5, F5): down and right of the window it was opened from (`from`), at its size, so it
 * never covers it exactly; at the top left of that display's work area when the cascade would run off it; centred on
 * the primary display at the default size when there is no such window. Then fitted like a restored window.
 */
export function newWindowBounds(from: Rect | null, displays: DisplayLike[], primary: DisplayLike): Rect {
  if (!from) {
    const area = primary.workArea;
    const centred = {
      x: area.x + Math.round((area.width - DEFAULT_WIDTH) / 2),
      y: area.y + Math.round((area.height - DEFAULT_HEIGHT) / 2),
      width: DEFAULT_WIDTH,
      height: DEFAULT_HEIGHT,
    };
    return fitToDisplays(centred, displays, primary);
  }
  const area = (displays.find((display) => overlap(from, display.workArea) > 0) ?? primary).workArea;
  const cascaded = { ...from, x: from.x + CASCADE, y: from.y + CASCADE };
  const fits =
    cascaded.x + cascaded.width <= area.x + area.width &&
    cascaded.y + cascaded.height <= area.y + area.height;
  const atCorner = from.x === area.x && from.y === area.y;
  return fitToDisplays(fits || atCorner ? cascaded : { ...from, x: area.x, y: area.y }, displays, primary);
}

/**
 * Frame options per platform (spec 03 §4): inset traffic lights on macOS, centred in the app's 44 px title bar
 * (design-language design §3 item 1), and a native frame elsewhere.
 */
export function windowFrameOptions(platform: NodeJS.Platform): {
  minWidth: number;
  minHeight: number;
  titleBarStyle?: 'hiddenInset';
  trafficLightPosition?: { x: number; y: number };
  autoHideMenuBar?: boolean;
} {
  return platform === 'darwin'
    ? {
        minWidth: MIN_WIDTH,
        minHeight: MIN_HEIGHT,
        titleBarStyle: 'hiddenInset',
        trafficLightPosition: { x: 16, y: 16 },
      }
    : // Windows and Linux: a per-window menu bar, hidden until Alt is pressed (WP 1.8 item 6).
      { minWidth: MIN_WIDTH, minHeight: MIN_HEIGHT, autoHideMenuBar: true };
}

/** A new window opens in the theme's background; without one, Electron's default white is Light's background. */
export function windowBackgroundOptions(background: string | null): { backgroundColor?: string } {
  return background === null ? {} : { backgroundColor: background };
}

/**
 * Closing this window ends the session: on Windows and Linux the app quits with its last window, so that window is
 * kept for restore like any window at quit. macOS keeps running without windows, so a close there is a close.
 */
export function closeEndsSession(options: { platform: NodeJS.Platform; openWindows: number }): boolean {
  return options.platform !== 'darwin' && options.openWindows <= 1;
}
