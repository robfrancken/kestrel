import { describe, expect, it, vi } from 'vitest';

import { createFetchWindow } from '../virtual/fetch-window';

/** A hand-cranked animation frame: callbacks run only when the test calls `flush()`. */
function frames() {
  let next = 1;
  const pending = new Map<number, () => void>();
  return {
    requestFrame: (cb: () => void) => {
      pending.set(next, cb);
      return next++;
    },
    cancelFrame: (id: number) => {
      pending.delete(id);
    },
    flush() {
      const callbacks = [...pending.values()];
      pending.clear();
      for (const cb of callbacks) cb();
    },
    get size() {
      return pending.size;
    },
  };
}

function setup(rowCount = 1_000_000, overscan = 10) {
  const frame = frames();
  const ensureRange = vi.fn<(start: number, end: number) => Promise<void>>(() => Promise.resolve());
  const window = createFetchWindow({
    ensureRange,
    rowCount: () => rowCount,
    overscan,
    requestFrame: frame.requestFrame,
    cancelFrame: frame.cancelFrame,
  });
  return { frame, ensureRange, window };
}

describe('fetch window (WP 1.9 item 1: ensureRange debounced to the frame)', () => {
  it('coalesces every visible-range change in a frame into one ensureRange call', () => {
    const { frame, ensureRange, window } = setup();
    window.update(0, 20);
    window.update(5, 25);
    window.update(40, 60);
    expect(ensureRange).not.toHaveBeenCalled();
    expect(frame.size).toBe(1);
    frame.flush();
    expect(ensureRange).toHaveBeenCalledTimes(1);
    // The last visible range wins, widened by the overscan on both sides.
    expect(ensureRange).toHaveBeenCalledWith(30, 70);
  });

  it('clamps the overscan to the dataset', () => {
    const { frame, ensureRange, window } = setup(50, 10);
    window.update(0, 20);
    frame.flush();
    expect(ensureRange).toHaveBeenLastCalledWith(0, 30);
    window.update(40, 50);
    frame.flush();
    expect(ensureRange).toHaveBeenLastCalledWith(30, 50);
  });

  it('asks once per frame, not once per row, while scrolling over many frames', () => {
    const { frame, ensureRange, window } = setup();
    for (let f = 0; f < 30; f++) {
      for (let step = 0; step < 4; step++) window.update(f * 100 + step, f * 100 + step + 40);
      frame.flush();
    }
    expect(ensureRange).toHaveBeenCalledTimes(30);
  });

  it('does not repeat a request for the range it asked for last', () => {
    const { frame, ensureRange, window } = setup();
    window.update(100, 140);
    frame.flush();
    window.update(100, 140);
    frame.flush();
    expect(ensureRange).toHaveBeenCalledTimes(1);
    window.refresh();
    frame.flush();
    expect(ensureRange).toHaveBeenCalledTimes(2);
  });

  it('does not ask again while the visible rows stay well inside the range it asked for', () => {
    const { frame, ensureRange, window } = setup(1_000_000, 100);
    window.update(1_000, 1_040);
    frame.flush();
    expect(ensureRange).toHaveBeenLastCalledWith(900, 1_140);
    // Scrolling a few rows a frame: still more than half the overscan from either edge.
    for (let top = 1_001; top <= 1_040; top++) {
      window.update(top, top + 40);
      frame.flush();
    }
    expect(ensureRange).toHaveBeenCalledTimes(1);
    // Within half the overscan of the bottom edge: ask for the new window.
    window.update(1_060, 1_100);
    frame.flush();
    expect(ensureRange).toHaveBeenCalledTimes(2);
    expect(ensureRange).toHaveBeenLastCalledWith(960, 1_200);
  });

  it('asks again when the dataset grows under a window that was clamped to it', () => {
    let rows = 50;
    const frame = frames();
    const ensureRange = vi.fn<(start: number, end: number) => Promise<void>>(() => Promise.resolve());
    const window = createFetchWindow({
      ensureRange,
      rowCount: () => rows,
      overscan: 100,
      requestFrame: frame.requestFrame,
      cancelFrame: frame.cancelFrame,
    });
    window.update(10, 50);
    frame.flush();
    expect(ensureRange).toHaveBeenLastCalledWith(0, 50);
    rows = 500;
    window.refresh();
    frame.flush();
    expect(ensureRange).toHaveBeenLastCalledWith(0, 150);
  });

  it('skips an empty dataset', () => {
    const { frame, ensureRange, window } = setup(0);
    window.update(0, 20);
    frame.flush();
    expect(ensureRange).not.toHaveBeenCalled();
  });

  it('swallows a failed fetch: the source owns its errors', async () => {
    const frame = frames();
    const ensureRange = vi.fn(() => Promise.reject(new Error('network')));
    const window = createFetchWindow({
      ensureRange,
      rowCount: () => 100,
      overscan: 0,
      requestFrame: frame.requestFrame,
      cancelFrame: frame.cancelFrame,
    });
    window.update(0, 10);
    frame.flush();
    await Promise.resolve();
    expect(ensureRange).toHaveBeenCalledTimes(1);
  });

  it('cancels the pending frame on dispose', () => {
    const { frame, ensureRange, window } = setup();
    window.update(0, 20);
    window.dispose();
    expect(frame.size).toBe(0);
    window.update(0, 20);
    frame.flush();
    expect(ensureRange).not.toHaveBeenCalled();
  });
});
