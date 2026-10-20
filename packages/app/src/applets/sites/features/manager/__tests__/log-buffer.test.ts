import type { SiteLogLine } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { appendLines, atBottom, EMPTY_LOG, fromPage, prependPage } from '../composables/log-buffer';

// Local sites design §5.2 and §11.1: the Logs tab's lines. The newest page first, older pages above it as the user
// scrolls up, followed lines below; a cap on what the window holds; Follow off once the user scrolls away from the end.

/** Lines of 10 bytes each (9 characters and the newline), from `first` on. */
const lines = (first: number, count: number): SiteLogLine[] =>
  Array.from({ length: count }, (_, i) => ({
    offset: (first + i) * 10,
    text: `line ${first + i}`.padEnd(9),
  }));

describe('the log buffer', () => {
  it('starts from the newest page and knows whether older lines can be read', () => {
    const view = fromPage({ lines: lines(5, 3), start: 50, end: 80, rotated: false });
    expect(view.lines.map((l) => l.offset)).toEqual([50, 60, 70]);
    expect(view).toMatchObject({ start: 50, end: 80, older: true });
    expect(fromPage({ lines: lines(0, 3), start: 0, end: 30, rotated: true }).older).toBe(false);
  });

  it('puts an older page above what it holds', () => {
    const view = prependPage(fromPage({ lines: lines(5, 3), start: 50, end: 80, rotated: false }), {
      lines: lines(0, 5),
      start: 0,
      end: 50,
      rotated: false,
    });
    expect(view.lines.map((l) => l.offset)).toEqual([0, 10, 20, 30, 40, 50, 60, 70]);
    expect(view).toMatchObject({ start: 0, end: 80, older: false });
  });

  it('appends followed lines past its end only, so a line read and followed shows once', () => {
    const view = appendLines(
      fromPage({ lines: lines(0, 3), start: 0, end: 30, rotated: false }),
      lines(2, 3),
      50,
    );
    expect(view.lines.map((l) => l.offset)).toEqual([0, 10, 20, 30, 40]);
    expect(view.end).toBe(50);
  });

  it('holds at most the cap, dropping the oldest lines, which can be read again', () => {
    const view = appendLines(
      fromPage({ lines: lines(0, 3), start: 0, end: 30, rotated: false }),
      lines(3, 4),
      70,
      5,
    );
    expect(view.lines.map((l) => l.offset)).toEqual([20, 30, 40, 50, 60]);
    expect(view).toMatchObject({ start: 20, older: true });
    const back = prependPage(view, { lines: lines(0, 2), start: 0, end: 20, rotated: false }, 5);
    expect(back.lines).toHaveLength(5);
    expect(back).toMatchObject({ start: 20, older: true });
  });

  it('is empty before anything is read', () => {
    expect(EMPTY_LOG).toEqual({ lines: [], start: 0, end: 0, older: false });
  });
});

describe('Follow', () => {
  it('stays on at the end of the view and pauses once the user scrolls up', () => {
    expect(atBottom({ scrollTop: 600, clientHeight: 400, scrollHeight: 1000 })).toBe(true);
    expect(atBottom({ scrollTop: 597, clientHeight: 400, scrollHeight: 1000 })).toBe(true);
    expect(atBottom({ scrollTop: 500, clientHeight: 400, scrollHeight: 1000 })).toBe(false);
    expect(atBottom({ scrollTop: 0, clientHeight: 400, scrollHeight: 300 })).toBe(true);
  });
});
