import type { Plot } from './layout';

// Which cursor position a pointer is on (WP 5.15 plan §2.5): the nearest by x on a line, an area or bars; on a
// scatter, the nearest point within NEAR px; on a pie, the slice under the pointer. A pointer move costs a binary
// search, so 50,000 points stay smooth.

const NEAR = 32;

/** The first position at or right of `x` (positions are in x order). */
function firstFrom(xs: Float64Array, x: number): number {
  let [lo, hi] = [0, xs.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((xs[mid] ?? 0) < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function nearestPosition(plot: Plot, x: number, y: number): number | null {
  const xs = plot.positionXs;
  if (xs.length === 0) return null;
  if (plot.type === 'pie') {
    const { frame } = plot;
    const [dx, dy] = [x - (frame.x + frame.width / 2), y - (frame.y + frame.height / 2)];
    if (Math.hypot(dx, dy) > Math.min(frame.width, frame.height) / 2) return null;
    const angle = (Math.atan2(dx, -dy) + 2 * Math.PI) % (2 * Math.PI);
    const index = plot.slices.findIndex((s) => angle >= s.start && angle < s.end);
    return index < 0 ? null : index;
  }
  const at = firstFrom(xs, x);
  if (plot.type !== 'scatter') {
    const [before, after] = [xs[at - 1], xs[at]];
    if (before === undefined) return at;
    if (after === undefined) return at - 1;
    return x - before <= after - x ? at - 1 : at;
  }
  let [best, bestDistance] = [null as number | null, NEAR];
  const consider = (k: number): boolean => {
    const px = xs[k];
    if (px === undefined || Math.abs(px - x) > NEAR) return false;
    for (const py of plot.position(k).ys) {
      if (py === null) continue;
      const distance = Math.hypot(px - x, py - y);
      if (distance <= bestDistance) [best, bestDistance] = [k, distance];
    }
    return true;
  };
  for (let k = at; consider(k); k++);
  for (let k = at - 1; consider(k); k--);
  return best;
}
