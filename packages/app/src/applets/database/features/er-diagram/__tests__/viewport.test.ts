import { describe, expect, it } from 'vitest';

import {
  ZOOM_MAX,
  ZOOM_MIN,
  centerOn,
  clampZoom,
  fitView,
  intersects,
  toScreen,
  toWorld,
  visibleWorld,
  zoomAt,
} from '../view/viewport';

// The canvas's view (WP 5.8 plan §2.5): screen = world × k + (x, y). Zoom keeps the point under the pointer still, fit
// shows the whole diagram no bigger than life, and the view never goes past 10–200 %.

const size = { width: 1000, height: 600 };

describe('viewport', () => {
  it('maps between world and screen', () => {
    const view = { x: 100, y: 50, k: 2 };
    expect(toScreen(view, { x: 10, y: 20 })).toEqual({ x: 120, y: 90 });
    expect(toWorld(view, { x: 120, y: 90 })).toEqual({ x: 10, y: 20 });
  });

  it('keeps the point under the pointer still when it zooms, within 10–200 %', () => {
    const view = { x: 0, y: 0, k: 1 };
    const pointer = { x: 300, y: 200 };
    const before = toWorld(view, pointer);
    const zoomed = zoomAt(view, 1.5, pointer);
    expect(zoomed.k).toBeCloseTo(1.5);
    const after = toWorld(zoomed, pointer);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
    expect(zoomAt(view, 100, pointer).k).toBe(ZOOM_MAX);
    expect(zoomAt(view, 0.001, pointer).k).toBe(ZOOM_MIN);
    expect(clampZoom(0.5)).toBe(0.5);
  });

  it('fits a diagram in the view, centred, never above 100 %', () => {
    const fitted = fitView({ width: 4000, height: 1200 }, size, 16);
    expect(fitted.k).toBeCloseTo((1000 - 32) / 4000);
    const small = fitView({ width: 100, height: 100 }, size, 16);
    expect(small.k).toBe(1);
    expect(toScreen(small, { x: 50, y: 50 })).toEqual({ x: 500, y: 300 });
    expect(fitView({ width: 0, height: 0 }, size, 16).k).toBe(1);
  });

  it('centres a box in the view at the zoom it has', () => {
    const view = centerOn({ x: 0, y: 0, k: 0.5 }, { x: 1000, y: 1000, width: 200, height: 100 }, size);
    expect(toScreen(view, { x: 1100, y: 1050 })).toEqual({ x: 500, y: 300 });
    expect(view.k).toBe(0.5);
  });

  it('knows the part of the world on screen, and what intersects it', () => {
    const world = visibleWorld({ x: -100, y: -50, k: 2 }, size);
    expect(world).toEqual({ x: 50, y: 25, width: 500, height: 300 });
    expect(intersects(world, { x: 0, y: 0, width: 60, height: 30 })).toBe(true);
    expect(intersects(world, { x: 551, y: 0, width: 10, height: 10 })).toBe(false);
  });
});
