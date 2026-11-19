// Unsaved work on close and quit (hunt 5 F11, F12): main never closes a window, or quits, behind its page's back. A
// window whose page listens for commands is asked first (the shell's `app.closeWindow`, over the menu-command channel)
// and answers with `window.close()` once nothing would be lost; a page that keeps its work never answers. A page that
// isn't listening (still loading, reloading, crashed) closes at once. Pure, so it is unit-tested without Electron.

/** `window`: the window's tabs go for good. `quit`: they come back on the next start, but not work held in memory. */
export type CloseReason = 'window' | 'quit';

export interface CloseGuardDeps {
  /** The open windows, in order. */
  ids(): string[];
  /**
   * Asks a window's page whether it may close; it answers through `answered`. `insist`: the user quit again while this
   * page still owed the last quit an answer, so a page still asking goes ahead without asking again.
   */
  ask(windowId: string, reason: CloseReason, insist: boolean): void;
  close(windowId: string): void;
  /** Starts the quit again, now that every window agreed. */
  quit(): void;
}

export interface CloseGuard {
  /** The page listens for commands, or stopped (a navigation, a crash). */
  setReady(windowId: string, ready: boolean): void;
  /** A window's 'close': true lets it close now; false holds it while its page is asked. */
  mayClose(windowId: string, reason: CloseReason): boolean;
  /** The app's 'before-quit': true lets the quit go on; false holds it while the windows are asked, one by one. */
  mayQuit(): boolean;
  /** The page called `window.close()`: the answer to a question, or a close of its own after asking itself. */
  answered(windowId: string): void;
  /** The window closed. */
  forget(windowId: string): void;
}

export function createCloseGuard(deps: CloseGuardDeps): CloseGuard {
  const ready = new Set<string>();
  /** Windows whose page agreed to close: their next 'close' goes through. */
  const cleared = new Set<string>();
  /** The question each page is answering: its own close, or the quit's. */
  const asked = new Map<string, 'close' | 'quit'>();
  /**
   * A quit being asked about: the windows left to ask, the one asked now, the ones that agreed, and the one asked to go
   * ahead. A cancel never answers, so a quit waits until the next one, or until its window is closed by hand.
   */
  let quit: { queue: string[]; current: string | null; agreed: Set<string>; insist: string | null } | null =
    null;
  /** Every window agreed: the quit goes ahead, and so does every close on its way out. */
  let quitting = false;

  /** Asks the next window about the quit; true when none is left. */
  function next(): boolean {
    if (!quit) return true;
    const id = quit.queue.shift();
    if (id === undefined) {
      quit = null;
      quitting = true;
      return true;
    }
    quit.current = id;
    asked.set(id, 'quit');
    deps.ask(id, 'quit', id === quit.insist);
    return false;
  }

  return {
    setReady(windowId, isReady) {
      if (isReady) {
        ready.add(windowId);
        return;
      }
      ready.delete(windowId);
      cleared.delete(windowId);
      asked.delete(windowId);
    },
    mayClose(windowId, reason) {
      if (quitting || cleared.has(windowId) || !ready.has(windowId)) return true;
      // The user turned to the window a quit waits for: that quit is over, and closing the window won't revive it.
      if (quit?.current === windowId) quit = null;
      asked.set(windowId, 'close');
      // A window's own close never goes ahead of its question: only a quit asked again does (mayQuit).
      deps.ask(windowId, reason, false);
      return false;
    },
    mayQuit() {
      if (quitting) return true;
      // Quitting again while a quit waits picks up where it waits, so nothing can hold a quit for ever: the windows that
      // agreed aren't asked again, and the one that hasn't answered is asked to go ahead. Its page closes at once if it
      // is still asking, and asks again if the user cancelled.
      const waiting = quit?.current ?? null;
      const agreed = quit?.agreed ?? new Set<string>();
      quit = {
        queue: deps.ids().filter((id) => ready.has(id) && !agreed.has(id)),
        current: null,
        agreed,
        insist: waiting !== null && asked.get(waiting) === 'quit' ? waiting : null,
      };
      return next();
    },
    answered(windowId) {
      const question = asked.get(windowId);
      asked.delete(windowId);
      if (question === 'quit') {
        // An answer to an earlier quit that is over is no longer awaited.
        if (quit?.current !== windowId) return;
        quit.agreed.add(windowId);
        if (next()) deps.quit();
        return;
      }
      cleared.add(windowId);
      deps.close(windowId);
    },
    forget(windowId) {
      ready.delete(windowId);
      cleared.delete(windowId);
      asked.delete(windowId);
      if (!quit) return;
      quit.queue = quit.queue.filter((id) => id !== windowId);
      if (quit.current === windowId && next()) deps.quit();
    },
  };
}
