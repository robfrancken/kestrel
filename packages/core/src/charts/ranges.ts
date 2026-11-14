import { suiteError } from '@suite/contracts';

// Equal ranges of x for chart.data's thinning in one pass (WP 5.15 plan §2.3). The x range of a result isn't known
// until every row is read, so the ranges start over the span of the points seen so far and grow to take any x outside
// it: the width doubles (or more, in one step) and neighbouring ranges merge. There are never more than `count`, so
// memory is bounded whatever the row count, and each range covers an equal span of x when the pass ends.

export class XRanges<T> {
  private slots: (T | undefined)[];
  private lo: number;
  private width: number;

  /** `count` ranges (even, at least 2) over [lo, hi], `hi` in the last one; `merge` folds `from` into `into`. */
  constructor(
    private readonly count: number,
    lo: number,
    hi: number,
    private readonly merge: (into: T, from: T) => void,
  ) {
    if (count < 2 || count % 2 !== 0) throw suiteError('INTERNAL', 'XRanges needs an even count of at least 2');
    this.slots = new Array<T | undefined>(count).fill(undefined);
    this.lo = lo;
    this.width = hi > lo ? (hi - lo) / (count - 1) : Math.max(Math.abs(lo), 1) * 2 ** -30;
  }

  /** The width of each range now. */
  get rangeWidth(): number {
    return this.width;
  }

  /** The range `x` falls in (made by `make` when empty), after growing the span to take it. */
  slot(x: number, make: () => T): T {
    if (!Number.isFinite(x)) throw suiteError('INTERNAL', 'XRanges takes finite values only');
    let index = Math.floor((x - this.lo) / this.width);
    while (index < 0 || index >= this.count) {
      this.grow(x);
      index = Math.floor((x - this.lo) / this.width);
    }
    const found = this.slots[index];
    if (found !== undefined) return found;
    const made = make();
    this.slots[index] = made;
    return made;
  }

  /** The ranges holding something, in x order, each with its midpoint. */
  entries(): { mid: number; value: T }[] {
    const found: { mid: number; value: T }[] = [];
    this.slots.forEach((value, k) => {
      if (value !== undefined) found.push({ mid: this.lo + (k + 0.5) * this.width, value });
    });
    return found;
  }

  /** Widens the span by a power of two that takes `x`, keeping the end on the other side, in one remap. */
  private grow(x: number): void {
    const span = this.count * this.width;
    const down = x < this.lo;
    // Up: lo + span·f > x. Down: lo − (f − 1)·span ≤ x.
    const needed = down ? (this.lo - x) / span + 1 : (x - this.lo) / span;
    const factor = 2 ** Math.max(1, Math.ceil(Math.log2(needed)));
    if (!Number.isFinite(factor * this.width))
      throw suiteError('INVALID_INPUT', 'The x values span more than a chart can draw');
    const shift = down ? (factor - 1) * this.count : 0;
    const next = new Array<T | undefined>(this.count).fill(undefined);
    this.slots.forEach((value, j) => {
      if (value === undefined) return;
      const k = Math.floor((shift + j) / factor);
      const there = next[k];
      if (there === undefined) next[k] = value;
      else this.merge(there, value);
    });
    if (down) this.lo -= (factor - 1) * span;
    this.width *= factor;
    this.slots = next;
  }
}
