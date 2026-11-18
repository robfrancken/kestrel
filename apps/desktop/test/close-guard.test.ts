import { describe, expect, it } from 'vitest';

import { createCloseGuard, type CloseReason } from '../src/main/close-guard';

// Hunt 5 F11, F12: main never closes a window, or quits, behind its page's back. A page that listens for commands is
// asked first and answers with window.close(); one that doesn't (loading, crashed) closes at once.

function setup(windows: string[] = ['a', 'b']) {
  const open = [...windows];
  const asked: [string, CloseReason][] = [];
  const closed: string[] = [];
  let quits = 0;
  const guard = createCloseGuard({
    ids: () => [...open],
    ask: (id, reason) => asked.push([id, reason]),
    close: (id) => closed.push(id),
    quit: () => quits++,
  });
  for (const id of windows) guard.setReady(id, true);
  return {
    guard,
    asked,
    closed,
    quits: () => quits,
    /** The window went: as Electron's 'closed' event reports it. */
    gone: (id: string) => {
      open.splice(open.indexOf(id), 1);
      guard.forget(id);
    },
  };
}

describe('closing a window', () => {
  it('asks the page first and holds the close', () => {
    const { guard, asked, closed } = setup();
    expect(guard.mayClose('a', 'window')).toBe(false);
    expect(asked).toEqual([['a', 'window']]);
    expect(closed).toEqual([]);
  });

  it('closes once the page agrees, and lets that close through', () => {
    const { guard, closed } = setup();
    guard.mayClose('a', 'window');
    guard.answered('a');
    expect(closed).toEqual(['a']);
    expect(guard.mayClose('a', 'window')).toBe(true);
  });

  it('passes the reason on: a close that ends the session asks only about what a quit would lose', () => {
    const { guard, asked } = setup(['a']);
    guard.mayClose('a', 'quit');
    expect(asked).toEqual([['a', 'quit']]);
  });

  it('closes a page that isn’t listening for commands at once', () => {
    const { guard, asked } = setup();
    guard.setReady('a', false);
    expect(guard.mayClose('a', 'window')).toBe(true);
    expect(asked).toEqual([]);
  });

  it('asks again after a cancel: the page kept the window', () => {
    const { guard, asked } = setup();
    guard.mayClose('a', 'window');
    expect(guard.mayClose('a', 'window')).toBe(false);
    expect(asked).toEqual([
      ['a', 'window'],
      ['a', 'window'],
    ]);
  });

  it('doesn’t let an earlier agreement close the window after it reloaded', () => {
    const { guard, asked } = setup();
    guard.mayClose('a', 'window');
    guard.answered('a');
    guard.setReady('a', false);
    guard.setReady('a', true);
    expect(guard.mayClose('a', 'window')).toBe(false);
    expect(asked).toHaveLength(2);
  });
});

describe('quitting', () => {
  it('asks every listening window in turn, then quits', () => {
    const { guard, asked, quits } = setup();
    expect(guard.mayQuit()).toBe(false);
    expect(asked).toEqual([['a', 'quit']]);
    guard.answered('a');
    expect(asked).toEqual([
      ['a', 'quit'],
      ['b', 'quit'],
    ]);
    expect(quits()).toBe(0);
    guard.answered('b');
    expect(quits()).toBe(1);
  });

  it('closes no window while it asks, and lets every window close once all agreed', () => {
    const { guard, closed } = setup();
    guard.mayQuit();
    guard.answered('a');
    guard.answered('b');
    expect(closed).toEqual([]);
    expect(guard.mayQuit()).toBe(true);
    expect(guard.mayClose('a', 'window')).toBe(true);
    expect(guard.mayClose('b', 'window')).toBe(true);
  });

  it('quits at once when no window is listening', () => {
    const { guard, asked } = setup();
    guard.setReady('a', false);
    guard.setReady('b', false);
    expect(guard.mayQuit()).toBe(true);
    expect(asked).toEqual([]);
  });

  it('stops at a window that keeps its work: the quit waits, and the next one starts over', () => {
    const { guard, asked, quits } = setup();
    guard.mayQuit();
    guard.answered('a');
    // b's page was cancelled: it never answers.
    expect(guard.mayQuit()).toBe(false);
    expect(asked.at(-1)).toEqual(['a', 'quit']);
    expect(quits()).toBe(0);
  });

  it('moves on when the window it waits for goes away', () => {
    const { guard, quits, gone } = setup();
    guard.mayQuit();
    guard.answered('a');
    gone('b');
    expect(quits()).toBe(1);
  });

  it('treats an answer to a close it no longer waits for as that close', () => {
    const { guard, closed, asked } = setup();
    guard.mayClose('a', 'window');
    guard.mayQuit();
    // The quit asked a too; a's answer settles the quit's question, not a close of its own.
    expect(asked).toEqual([
      ['a', 'window'],
      ['a', 'quit'],
    ]);
    guard.answered('a');
    expect(closed).toEqual([]);
    expect(asked.at(-1)).toEqual(['b', 'quit']);
  });
});
