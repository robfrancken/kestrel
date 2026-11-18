// Unsaved work on close and quit (hunt 5 F11, F12): main never closes a window, or quits, behind its page's back. A
// window whose page listens for commands is asked first (the shell's `app.closeWindow`, over the menu-command channel)
// and answers with `window.close()` once nothing would be lost; a page that keeps its work never answers. A page that
// isn't listening (still loading, reloading, crashed) closes at once. Pure, so it is unit-tested without Electron.

/** `window`: the window's tabs go for good. `quit`: they come back on the next start, but not work held in memory. */
export type CloseReason = 'window' | 'quit';

export interface CloseGuardDeps {
  /** The open windows, in order. */
  ids(): string[];
  /** Asks a window's page whether it may close; it answers through `answered`. */
  ask(windowId: string, reason: CloseReason): void;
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
  /** A quit being asked about: the windows left to ask, and the one asked now. */
  let quit: { queue: string[]; current: string | null } | null = null;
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
    deps.ask(id, 'quit');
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
      asked.set(windowId, 'close');
      deps.ask(windowId, reason);
      return false;
    },
    mayQuit() {
      if (quitting) return true;
      // A new quit starts over: a window that kept its work last time is asked again.
      quit = { queue: deps.ids().filter((id) => ready.has(id)), current: null };
      return next();
    },
    answered(windowId) {
      const question = asked.get(windowId);
      asked.delete(windowId);
      if (question === 'quit') {
        // An answer to an earlier quit that was started over is no longer awaited.
        if (quit?.current === windowId && next()) deps.quit();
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
