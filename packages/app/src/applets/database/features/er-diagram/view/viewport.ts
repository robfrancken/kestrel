// The canvas's view (WP 5.8 plan §2.5): a point in the world is at `world × k + (x, y)` on screen. Zoom is kept between
// 5 % and 200 % (5 %, not the plan's 10 %, so Fit shows a 500-table diagram whole in a narrow canvas); fit shows the
// whole diagram, centred, no bigger than life.

export interface View {
  x: number;
  y: number;
  k: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export const ZOOM_MIN = 0.05;
export const ZOOM_MAX = 2;
/** One step of the zoom buttons and keys. */
export const ZOOM_STEP = 1.2;

export const clampZoom = (k: number): number => Math.min(Math.max(k, ZOOM_MIN), ZOOM_MAX);

export const toScreen = (view: View, p: { x: number; y: number }) => ({
  x: p.x * view.k + view.x,
  y: p.y * view.k + view.y,
});

export const toWorld = (view: View, p: { x: number; y: number }) => ({
  x: (p.x - view.x) / view.k,
  y: (p.y - view.y) / view.k,
});

/** The view zoomed by `factor`, with the world point under `pointer` staying under it. */
export function zoomAt(view: View, factor: number, pointer: { x: number; y: number }): View {
  const k = clampZoom(view.k * factor);
  const world = toWorld(view, pointer);
  return { k, x: pointer.x - world.x * k, y: pointer.y - world.y * k };
}

/** The whole of `bounds` (from 0, 0) in a view of `size`, `padding` px from its edges. */
export function fitView(bounds: Size, size: Size, padding: number): View {
  const k =
    bounds.width <= 0 || bounds.height <= 0
      ? 1
      : clampZoom(
          Math.min(1, (size.width - 2 * padding) / bounds.width, (size.height - 2 * padding) / bounds.height),
        );
  return { k, x: (size.width - bounds.width * k) / 2, y: (size.height - bounds.height * k) / 2 };
}

/** The view moved so `rect` is in the middle, at the same zoom. */
export const centerOn = (view: View, rect: Rect, size: Size): View => ({
  k: view.k,
  x: size.width / 2 - (rect.x + rect.width / 2) * view.k,
  y: size.height / 2 - (rect.y + rect.height / 2) * view.k,
});

/** The part of the world a view of `size` shows. */
export const visibleWorld = (view: View, size: Size): Rect => ({
  x: -view.x / view.k,
  y: -view.y / view.k,
  width: size.width / view.k,
  height: size.height / view.k,
});

export const intersects = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** `rect` grown by `fraction` of its size on every side. */
export const grown = (rect: Rect, fraction: number): Rect => ({
  x: rect.x - rect.width * fraction,
  y: rect.y - rect.height * fraction,
  width: rect.width * (1 + 2 * fraction),
  height: rect.height * (1 + 2 * fraction),
});
