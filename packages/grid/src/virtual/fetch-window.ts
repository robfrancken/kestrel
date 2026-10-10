// WP 1.9 item 1: the grid asks its RowSource for rows at most once per animation frame, for the visible range
// widened by an overscan, however many scroll events the frame saw.

export interface FetchWindowOptions {
  ensureRange(start: number, end: number): Promise<void>;
  rowCount(): number;
  /** Rows fetched beyond each edge of the visible range. */
  overscan: number;
  requestFrame?: (cb: () => void) => number;
  cancelFrame?: (id: number) => void;
}

export interface FetchWindow {
  /** The visible rows changed: `start` inclusive, `end` exclusive. */
  update(start: number, end: number): void;
  /** Forget the last request, so the next frame asks again (the dataset changed under us). */
  refresh(): void;
  dispose(): void;
}

export function createFetchWindow(options: FetchWindowOptions): FetchWindow {
  const requestFrame = options.requestFrame ?? ((cb: () => void) => requestAnimationFrame(cb));
  const cancelFrame = options.cancelFrame ?? ((id: number) => cancelAnimationFrame(id));
  let visible: [number, number] | null = null;
  let lastStart = -1;
  let lastEnd = -1;
  let frame: number | null = null;
  let disposed = false;

  function flush(): void {
    frame = null;
    if (!visible) return;
    const count = options.rowCount();
    // Hysteresis: while the visible rows stay more than half the overscan inside the last request, a steady
    // scroll needs nothing new, so the source isn't asked on every frame.
    const margin = Math.floor(options.overscan / 2);
    if (
      lastEnd > lastStart &&
      Math.max(0, visible[0] - margin) >= lastStart &&
      Math.min(count, visible[1] + margin) <= lastEnd
    )
      return;
    const start = Math.max(0, visible[0] - options.overscan);
    const end = Math.min(count, visible[1] + options.overscan);
    if (end <= start || (start === lastStart && end === lastEnd)) return;
    lastStart = start;
    lastEnd = end;
    // The source reports its own failures; a rejected fetch must not become an unhandled rejection here.
    options.ensureRange(start, end).catch(() => {});
  }

  function schedule(): void {
    if (disposed || frame !== null) return;
    frame = requestFrame(flush);
  }

  return {
    update(start, end) {
      visible = [start, end];
      schedule();
    },
    refresh() {
      lastStart = lastEnd = -1;
      schedule();
    },
    dispose() {
      disposed = true;
      if (frame !== null) cancelFrame(frame);
      frame = null;
    },
  };
}
