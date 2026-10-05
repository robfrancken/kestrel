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
}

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

/** Saved windows from the file's text; a missing or corrupt file, or a bad entry, is skipped rather than fatal. */
export function parseWindowState(text: string | null): SavedWindow[] {
  if (text === null) return [];
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  if (typeof data !== 'object' || data === null) return [];
  const windows = (data as { windows?: unknown }).windows;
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
  try {
    return parseWindowState(readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
}

/** Writes atomically (temp file, then rename), so a crash mid-write never leaves a corrupt file. */
export function writeWindowState(file: string, windows: SavedWindow[]): void {
  const data: WindowStateFile = { version: 1, windows };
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

/** Frame options per platform (spec 03 §4): inset traffic lights on macOS, a native frame elsewhere. */
export function windowFrameOptions(platform: NodeJS.Platform): {
  minWidth: number;
  minHeight: number;
  titleBarStyle?: 'hiddenInset';
  autoHideMenuBar?: boolean;
} {
  return platform === 'darwin'
    ? { minWidth: MIN_WIDTH, minHeight: MIN_HEIGHT, titleBarStyle: 'hiddenInset' }
    : // Windows and Linux: a per-window menu bar, hidden until Alt is pressed (WP 1.8 item 6).
      { minWidth: MIN_WIDTH, minHeight: MIN_HEIGHT, autoHideMenuBar: true };
}

/**
 * Closing this window ends the session: on Windows and Linux the app quits with its last window, so that window is
 * kept for restore like any window at quit. macOS keeps running without windows, so a close there is a close.
 */
export function closeEndsSession(options: { platform: NodeJS.Platform; openWindows: number }): boolean {
  return options.platform !== 'darwin' && options.openWindows <= 1;
}
