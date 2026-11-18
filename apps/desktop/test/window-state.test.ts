import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  closeEndsSession,
  fitToDisplays,
  MIN_HEIGHT,
  MIN_WIDTH,
  newWindowBounds,
  parseWindowBackground,
  parseWindowState,
  readWindowBackground,
  readWindowState,
  windowBackgroundOptions,
  windowFrameOptions,
  writeWindowState,
  type SavedWindow,
} from '../src/main/window-state';

const primary = { workArea: { x: 0, y: 0, width: 1920, height: 1080 } };
const second = { workArea: { x: 1920, y: 0, width: 2560, height: 1440 } };

const saved = (overrides: Partial<SavedWindow> = {}): SavedWindow => ({
  id: '0192f5c0-0000-7000-8000-000000000001',
  bounds: { x: 100, y: 100, width: 1200, height: 800 },
  maximized: false,
  fullScreen: false,
  ...overrides,
});

describe('parseWindowState', () => {
  it('returns no windows for a missing file', () => {
    expect(parseWindowState(null)).toEqual([]);
  });

  it('returns no windows for a corrupt file', () => {
    expect(parseWindowState('{not json')).toEqual([]);
    expect(parseWindowState('"a string"')).toEqual([]);
    expect(parseWindowState('{"version":1,"windows":"nope"}')).toEqual([]);
  });

  it('keeps valid windows and drops invalid entries', () => {
    const good = saved();
    const text = JSON.stringify({
      version: 1,
      windows: [
        good,
        { id: 'x', bounds: { x: 'a' } },
        { ...good, id: '' },
        { ...good, bounds: { ...good.bounds, width: Number.NaN } },
      ],
    });
    expect(parseWindowState(text)).toEqual([good]);
  });

  it('drops duplicate ids', () => {
    const text = JSON.stringify({ version: 1, windows: [saved(), saved()] });
    expect(parseWindowState(text)).toHaveLength(1);
  });
});

describe('readWindowState and writeWindowState', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('round-trips through windows.json and tolerates a missing file', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'suite-ws-'));
    const file = path.join(dir, 'windows.json');
    expect(readWindowState(file)).toEqual([]);
    writeWindowState(file, [saved()]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ version: 1 });
    expect(readWindowState(file)).toEqual([saved()]);
  });

  it('reads a corrupt file as empty', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'suite-ws-'));
    const file = path.join(dir, 'windows.json');
    writeFileSync(file, '\u0000garbage');
    expect(readWindowState(file)).toEqual([]);
    expect(readWindowBackground(file)).toBeNull();
  });

  // Theming design §3, §10: the theme's background is kept for the next start, so windows open without a flash.
  it('stores the background next to the windows, still as version 1', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'suite-ws-'));
    const file = path.join(dir, 'windows.json');
    expect(readWindowBackground(file)).toBeNull();
    writeWindowState(file, [saved()], '#2e3440');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ version: 1, background: '#2e3440' });
    expect(readWindowBackground(file)).toBe('#2e3440');
    expect(readWindowState(file)).toEqual([saved()]);
    writeWindowState(file, [saved()]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).not.toHaveProperty('background');
  });
});

describe('parseWindowBackground', () => {
  it('reads a #rrggbb background, lower-cased', () => {
    expect(parseWindowBackground(JSON.stringify({ version: 1, windows: [], background: '#2E3440' }))).toBe(
      '#2e3440',
    );
  });

  it('is null for a missing file, a file from before theming, or a bad value', () => {
    expect(parseWindowBackground(null)).toBeNull();
    expect(parseWindowBackground('{not json')).toBeNull();
    expect(parseWindowBackground('null')).toBeNull();
    expect(parseWindowBackground(JSON.stringify({ version: 1, windows: [saved()] }))).toBeNull();
    for (const background of ['red', '#fff', '#2e344080', 'url(x)', 12, null]) {
      expect(parseWindowBackground(JSON.stringify({ version: 1, windows: [], background }))).toBeNull();
    }
  });
});

describe('windowBackgroundOptions', () => {
  it("opens a window in the theme's background", () => {
    expect(windowBackgroundOptions('#2e3440')).toEqual({ backgroundColor: '#2e3440' });
  });

  it("leaves Electron's default (Light's white) when no background is known", () => {
    expect(windowBackgroundOptions(null)).toEqual({});
  });
});

describe('fitToDisplays', () => {
  it('keeps bounds that sit on a connected display', () => {
    const bounds = { x: 2000, y: 100, width: 1200, height: 800 };
    expect(fitToDisplays(bounds, [primary, second], primary)).toEqual(bounds);
  });

  it('moves bounds from a removed display to the primary display', () => {
    const bounds = { x: 4000, y: 200, width: 1200, height: 800 };
    const fitted = fitToDisplays(bounds, [primary], primary);
    expect(fitted).toEqual({ x: 360, y: 140, width: 1200, height: 800 });
  });

  it('moves a window that only shows a sliver on a display', () => {
    const bounds = { x: 1900, y: 100, width: 1200, height: 800 };
    const fitted = fitToDisplays(bounds, [primary], primary);
    expect(fitted.x).toBeGreaterThanOrEqual(0);
    expect(fitted.x + fitted.width).toBeLessThanOrEqual(1920);
  });

  it('shrinks a window larger than the primary work area', () => {
    const bounds = { x: 5000, y: 0, width: 3000, height: 2000 };
    expect(fitToDisplays(bounds, [primary], primary)).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
  });

  it('enforces the minimum size of 800 × 500', () => {
    const fitted = fitToDisplays({ x: 10, y: 10, width: 200, height: 100 }, [primary], primary);
    expect(fitted.width).toBe(MIN_WIDTH);
    expect(fitted.height).toBe(MIN_HEIGHT);
    expect([MIN_WIDTH, MIN_HEIGHT]).toEqual([800, 500]);
  });
});

// Hunt 5, F5: New window opened exactly on top of the window it came from.
describe('newWindowBounds', () => {
  it('centres the first window on the primary display at the default size', () => {
    expect(newWindowBounds(null, [primary, second], primary)).toEqual({
      x: 360,
      y: 140,
      width: 1200,
      height: 800,
    });
  });

  it('opens down and right of the window it came from, at its size', () => {
    const from = { x: 360, y: 140, width: 1000, height: 700 };
    expect(newWindowBounds(from, [primary], primary)).toEqual({ x: 382, y: 162, width: 1000, height: 700 });
  });

  it('cascades on the display the window is on', () => {
    const from = { x: 2000, y: 100, width: 1200, height: 800 };
    expect(newWindowBounds(from, [primary, second], primary)).toEqual({
      x: 2022,
      y: 122,
      width: 1200,
      height: 800,
    });
  });

  it('starts again at the top left of the work area when the cascade would run off it', () => {
    const from = { x: 700, y: 270, width: 1200, height: 800 };
    expect(newWindowBounds(from, [primary], primary)).toEqual({ x: 0, y: 0, width: 1200, height: 800 });
  });

  it('never opens exactly on the window it came from, even one that fills the work area', () => {
    const from = { x: 0, y: 0, width: 1920, height: 1080 };
    const bounds = newWindowBounds(from, [primary], primary);
    expect([bounds.x, bounds.y]).not.toEqual([from.x, from.y]);
  });
});

describe('windowFrameOptions', () => {
  it('uses the inset title bar on macOS, its traffic lights centred in the 44 px title bar', () => {
    expect(windowFrameOptions('darwin')).toMatchObject({
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: 16 },
      minWidth: 800,
      minHeight: 500,
    });
  });

  it('uses a native frame with an auto-hidden menu bar on Windows and Linux', () => {
    for (const platform of ['win32', 'linux'] as const) {
      const options = windowFrameOptions(platform);
      expect(options).not.toHaveProperty('titleBarStyle');
      expect(options).not.toHaveProperty('trafficLightPosition');
      expect(options).toMatchObject({ minWidth: 800, minHeight: 500, autoHideMenuBar: true });
    }
  });
});

describe('closeEndsSession', () => {
  it('treats closing the last window on Windows and Linux as quitting (the app exits), so it is kept', () => {
    expect(closeEndsSession({ platform: 'win32', openWindows: 1 })).toBe(true);
    expect(closeEndsSession({ platform: 'linux', openWindows: 1 })).toBe(true);
  });

  it('is an ordinary close with other windows open, and always on macOS (the app keeps running)', () => {
    expect(closeEndsSession({ platform: 'win32', openWindows: 2 })).toBe(false);
    expect(closeEndsSession({ platform: 'darwin', openWindows: 1 })).toBe(false);
  });
});
