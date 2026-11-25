import type { SiteLogLine } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { manager, tryCore } from '../composables/context';
import { appendLines, EMPTY_LOG, fromPage, prependPage, type LogView } from '../composables/log-buffer';

// The Logs tab's one followed process (local sites design §5.2, §11.1). The window follows it in the core while the tab
// shows it, reads the newest page, and appends what sites.log brings; lines that arrive while a page is being read wait
// and are appended after it, past its end. A rotation or a clear (`reset`) reads the end again. The core releases a
// window's follows when the window closes. Wrap lines (hunt 7) is the user's, kept in uiState like other view toggles.

interface Target {
  siteId: string;
  process: string;
}

/** Where Wrap lines is kept for the user. */
const WRAP_KEY = 'sites.logs.wrap';

const same = (a: Target | null, b: Target | null): boolean =>
  a !== null && b !== null && a.siteId === b.siteId && a.process === b.process;

export const useSiteLogsStore = defineStore('sites.manager.logs', () => {
  const target = shallowRef<Target | null>(null);
  const view = shallowRef<LogView>(EMPTY_LOG);
  /** Lines from the end are on screen and the first page is in. */
  const ready = shallowRef(false);
  const loadingOlder = shallowRef(false);
  /** sites.log events that arrived while a page was being read. */
  let waiting: { lines: SiteLogLine[]; end: number }[] = [];
  let reading = false;
  /** Long lines wrap instead of scrolling sideways. */
  const wrap = shallowRef(false);

  /** Reads the user's Wrap lines (as the Logs tab opens: another window may have changed it). */
  async function loadWrap(): Promise<void> {
    const saved = await manager()
      .core.uiState.get({ key: WRAP_KEY })
      .catch(() => null);
    if (typeof saved?.value === 'boolean') wrap.value = saved.value;
  }

  async function setWrap(on: boolean): Promise<void> {
    wrap.value = on;
    await manager()
      .core.uiState.set({ key: WRAP_KEY, value: on })
      .catch(() => undefined);
  }

  /** Reads the newest page, then appends what arrived meanwhile. */
  async function readEnd(of: Target): Promise<void> {
    reading = true;
    waiting = [];
    const page = await tryCore('sites.error.logs', () => manager().core.sites.logs.read(of));
    reading = false;
    if (!same(target.value, of)) return;
    let next = page ? fromPage(page) : EMPTY_LOG;
    for (const event of waiting) next = appendLines(next, event.lines, event.end);
    waiting = [];
    view.value = next;
    ready.value = true;
  }

  /** Follows a process in place of the one before. */
  async function show(siteId: string, process: string): Promise<void> {
    const next = { siteId, process };
    if (same(target.value, next)) return;
    await hide();
    target.value = next;
    view.value = EMPTY_LOG;
    ready.value = false;
    const followed = await tryCore('sites.error.logs', () => manager().core.sites.logs.follow(next));
    if (followed !== undefined && same(target.value, next)) await readEnd(next);
  }

  /** Stops following (the tab went away). */
  async function hide(): Promise<void> {
    const was = target.value;
    target.value = null;
    view.value = EMPTY_LOG;
    ready.value = false;
    if (was)
      await manager()
        .core.sites.logs.unfollow(was)
        .catch(() => undefined);
  }

  async function loadOlder(): Promise<void> {
    const of = target.value;
    if (of === null || !view.value.older || loadingOlder.value) return;
    loadingOlder.value = true;
    const page = await tryCore('sites.error.logs', () =>
      manager().core.sites.logs.read({ ...of, before: view.value.start }),
    );
    loadingOlder.value = false;
    if (page && same(target.value, of)) view.value = prependPage(view.value, page);
  }

  /** Empties the log (both files in the core); the reset event that follows reads the empty end. */
  async function clear(): Promise<void> {
    const of = target.value;
    if (of === null) return;
    await tryCore('sites.error.clear', () => manager().core.sites.logs.clear(of));
  }

  function listen(ctx: FeatureContext): () => void {
    const off = ctx.core.on('sites.log', ({ siteId, process, lines, end, reset }) => {
      const of = target.value;
      if (!same(of, { siteId, process }) || of === null) return;
      if (reset) void readEnd(of);
      else if (reading) waiting.push({ lines, end });
      else view.value = appendLines(view.value, lines, end);
    });
    return () => {
      off();
      void hide().catch(() => undefined);
    };
  }

  return { target, view, ready, loadingOlder, wrap, show, hide, loadOlder, clear, loadWrap, setWrap, listen };
});
