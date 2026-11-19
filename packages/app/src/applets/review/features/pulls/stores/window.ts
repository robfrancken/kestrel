import {
  BROWSER_BLOCKED_MAX,
  toSuiteError,
  type BrowserChangeReason,
  type BrowserHost,
  type CompareSide,
  type OverlayBlend,
  type Persona,
  type ReviewBrowser,
  type ReviewCapture,
  type ReviewCaptureSummary,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef, watch } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { evidenceKey, quickRefusal, refusalOf, toBase64 } from '../composables/evidence';
import { addressHost, captureStepId, hostKey } from '../composables/window';
import { useReviewStore } from './review';
import { useSessionStore } from './session';

// The open session's review window (review Phase 3 plan §3.1.1, PR 10, REVIEW-18): the window's state as the core
// keeps it (its address with query values elided, its lists and what its page was refused), what main says happens in
// it (review.browser.changed), and the session's captures. Main shows the site; this window only drives it. Capture
// takes the step whose row last had the focus, else the first unanswered one; the capture list is refreshed from
// capture's answer, since the session's change event comes before the capture is listed (security review of #365).
// No proxy credential or login URL ever reaches this store: the core keeps them.
//
// Plan §3.6 (WP 14.16): a session can have a window per persona of its site, signed in through the site's login
// command, and a side-by-side one with the base branch's site; the strip drives the one picked (`browser`). The
// personas come as ids and labels only. Sync sends a side-by-side window's other view to the same page; its capture
// takes both views.

/** How the mock-up is shown (OverlayFields without the image). */
export interface OverlayState {
  opacity: number;
  offset: { x: number; y: number };
  follow: boolean;
  blend: OverlayBlend;
  /** Hidden, the mock-up keeps its place and stays on. */
  visible: boolean;
}

/** The furthest a mock-up is nudged, as OverlayFields allows, and how long a change waits before it is sent. */
const OFFSET_MAX = 4_096;
const OVERLAY_SEND_MS = 150;

interface Change {
  browserId: string;
  reason: BrowserChangeReason;
  url?: string;
  host?: string;
  port?: number;
  side?: CompareSide;
}

/** What a window is opened as: plain, as a persona, beside the base site, or both. */
export interface WindowKind {
  persona?: string;
  baseSiteId?: string;
}

/** Whether `browser` is the window opened as `kind`: one per session, persona and layout. */
export const isKind = (browser: ReviewBrowser, kind: WindowKind): boolean =>
  (browser.persona?.id ?? null) === (kind.persona ?? null) &&
  (browser.base !== undefined) === (kind.baseSiteId !== undefined);

export const useReviewWindowStore = defineStore('review.window', () => {
  const review = useReviewStore();
  const sessions = useSessionStore();
  const ctx = (): FeatureContext => review.context();

  /** The session's review windows, in the order they opened, and the one the strip drives. */
  const opened = shallowRef<ReviewBrowser[]>([]);
  const picked = shallowRef<string | null>(null);
  const browser = computed(
    () => opened.value.find((found) => found.id === picked.value) ?? opened.value[0] ?? null,
  );
  /** Plan §3.6: the target site's personas, ids and labels only; none for a URL target or a site not run yet. */
  const personas = shallowRef<Persona[]>([]);
  /** The windows main says crashed, until they navigate or reload. */
  const crashedIds = shallowRef<ReadonlySet<string>>(new Set());
  const crashed = computed(() => browser.value !== null && crashedIds.value.has(browser.value.id));
  /** A typed address the window may not open yet, and its host to allow first (null when it isn't one). */
  const notCovered = shallowRef<{ url: string; host: BrowserHost | null; name: string } | null>(null);
  /** `host:port` → the https page a refused popup asked for: Open in browser sends it to the user's browser. */
  const popups = shallowRef<Record<string, string>>({});
  /** The open session's captures, oldest first. */
  const captures = shallowRef<ReviewCaptureSummary[]>([]);
  /** The capture the viewer shows. */
  const viewing = shallowRef<ReviewCapture | null>(null);
  const focusedStep = shallowRef<string | null>(null);
  /** Phase 3 plan §3.2.2: the design mock-up over the site, how it is shown; null while there is none. */
  const overlay = shallowRef<OverlayState | null>(null);
  /** The mock-up's file name, for the overlay panel: kept here, never sent. */
  const overlayName = shallowRef<string | null>(null);
  /** The mock-up's bytes, kept only in memory to send again: never stored, posted or shown to the site. */
  let overlayImage: string | null = null;
  let overlayTimer: ReturnType<typeof setTimeout> | null = null;
  let loads = 0;

  function forget(): void {
    dropOverlay();
    opened.value = [];
    picked.value = null;
    crashedIds.value = new Set();
    notCovered.value = null;
    popups.value = {};
  }

  /** A window as the core answered it now: kept in its place, or added and picked. */
  function put(next: ReviewBrowser): void {
    const at = opened.value.findIndex((found) => found.id === next.id);
    opened.value =
      at < 0 ? [...opened.value, next] : opened.value.map((found) => (found.id === next.id ? next : found));
  }

  /** Fields of a window still open, as they are now (another change may have come while a call ran). */
  function patch(browserId: string, fields: Partial<ReviewBrowser>): void {
    const now = opened.value.find((found) => found.id === browserId);
    if (now) put({ ...now, ...fields });
  }

  function crash(browserId: string, on: boolean): void {
    if (crashedIds.value.has(browserId) === on) return;
    const next = new Set(crashedIds.value);
    if (on) next.add(browserId);
    else next.delete(browserId);
    crashedIds.value = next;
  }

  /** A window gone: the strip drives another of the session's, if any. */
  function drop(browserId: string): void {
    if (browser.value?.id === browserId) dropOverlay();
    opened.value = opened.value.filter((found) => found.id !== browserId);
    crash(browserId, false);
    if (picked.value === browserId) picked.value = opened.value[0]?.id ?? null;
    notCovered.value = null;
  }

  /** The strip drives another of the session's windows. */
  function pick(browserId: string): void {
    if (!opened.value.some((found) => found.id === browserId)) return;
    picked.value = browserId;
    notCovered.value = null;
  }

  /** The asking window's review windows for the open session, if any are open (after a reload too). */
  async function find(): Promise<void> {
    const session = sessions.session;
    forget();
    if (!session) return;
    try {
      const open = await ctx().core.review.browser.list();
      if (sessions.session?.id === session.id)
        opened.value = open.filter((found) => found.sessionId === session.id);
    } catch {
      // Nothing open: Open in review window is offered.
    }
  }

  /** The target site's personas; none when the core can't say (no site yet, or the site's recipe lists none). */
  async function loadPersonas(): Promise<void> {
    const session = sessions.session;
    if (!session || session.target.kind !== 'site' || session.target.siteId === null) {
      personas.value = [];
      return;
    }
    try {
      const listed = await ctx().core.review.browser.personas({ sessionId: session.id });
      if (sessions.session?.id === session.id) personas.value = listed;
    } catch {
      personas.value = [];
    }
  }

  async function loadCaptures(): Promise<void> {
    const session = sessions.session;
    const mine = ++loads;
    if (!session) {
      captures.value = [];
      return;
    }
    try {
      const listed = await ctx().core.review.captures.list({ sessionId: session.id });
      if (mine === loads) captures.value = listed;
    } catch (error) {
      if (mine === loads) review.fail('review.capture.error.list', error);
    }
  }

  /** The window opened as `kind`, if one is open. */
  const windowOf = (kind: WindowKind): ReviewBrowser | null =>
    opened.value.find((found) => isKind(found, kind)) ?? null;

  /**
   * Opens the session's window as `kind` (§3.1.1, §3.6), or picks it when it is open. A persona signs in through the
   * site's login command first, which may ask the recipe's "Run a program?" box.
   */
  async function open(kind: WindowKind = {}): Promise<void> {
    const session = sessions.session;
    if (!session) return;
    const already = windowOf(kind);
    if (already) {
      pick(already.id);
      return;
    }
    try {
      const shown = await ctx().core.review.browser.open({ sessionId: session.id, ...kind });
      if (sessions.session?.id !== session.id) return;
      put(shown);
      pick(shown.id);
      crash(shown.id, false);
    } catch (error) {
      review.fail(
        kind.persona === undefined ? 'review.window.error.open' : 'review.window.error.signIn',
        error,
      );
    }
  }

  /** Plan §3.6: a side-by-side window's other view goes to the page `from`'s view shows. */
  async function sync(from: CompareSide): Promise<void> {
    const shown = browser.value;
    if (!shown?.base) return;
    try {
      await ctx().core.review.browser.sync({ browserId: shown.id, from });
    } catch (error) {
      review.fail('review.window.error.sync', error);
    }
  }

  async function navigate(to: { url: string } | 'back' | 'forward' | 'reload'): Promise<void> {
    const shown = browser.value;
    if (!shown) return;
    notCovered.value = null;
    try {
      await ctx().core.review.browser.navigate({ browserId: shown.id, to });
      if (to === 'reload') crash(shown.id, false);
    } catch (error) {
      const e = toSuiteError(error);
      const host = (e.data as { reason?: unknown; host?: unknown } | undefined) ?? {};
      if (
        e.code === 'INVALID_INPUT' &&
        host.reason === 'notCovered' &&
        typeof host.host === 'string' &&
        typeof to === 'object'
      )
        notCovered.value = { url: to.url, host: addressHost(to.url), name: host.host };
      else review.fail('review.window.error.navigate', error);
    }
  }

  /** Allows `host` for the window (and the repository, `remember`); false when it couldn't, which a toast says. */
  async function allow(host: BrowserHost, remember: boolean): Promise<boolean> {
    const shown = browser.value;
    if (!shown) return false;
    try {
      put(
        await ctx().core.review.browser.allow({
          browserId: shown.id,
          host: host.host,
          port: host.port,
          remember,
        }),
      );
      return true;
    } catch (error) {
      review.fail('review.window.error.allow', error);
      return false;
    }
  }

  /** Allows for the window the host a typed address was refused for, then opens that address (hunt 6 F4). */
  async function allowRefused(): Promise<void> {
    const refused = notCovered.value;
    if (refused?.host && (await allow(refused.host, false))) await navigate({ url: refused.url });
  }

  async function capture(): Promise<void> {
    const shown = browser.value;
    const session = sessions.session;
    if (!shown || !session) return;
    const stepId = captureStepId(session.steps, focusedStep.value);
    if (stepId === null) return;
    try {
      const answer = await ctx().core.review.browser.capture({ browserId: shown.id, stepId });
      // Side by side, both views: the branch's, then the base's.
      const taken = [answer.capture, ...(answer.base ? [answer.base.capture] : [])];
      const ids = new Set(taken.map((kept) => kept.id));
      // A list already on its way was read before this capture was stored: this answer wins.
      loads++;
      captures.value = [...captures.value.filter((kept) => !ids.has(kept.id)), ...taken];
      const title = session.steps.find((step) => step.id === stepId)?.title ?? stepId;
      ctx().toasts.show({
        kind: 'success',
        title: ctx().i18n.t(answer.base ? 'review.capture.takenBoth' : 'review.capture.taken', {
          step: title,
        }),
      });
    } catch (error) {
      review.fail('review.capture.error.take', error);
    }
  }

  async function close(): Promise<void> {
    const shown = browser.value;
    if (!shown) return;
    try {
      await ctx().core.review.browser.close({ browserId: shown.id });
      drop(shown.id);
    } catch (error) {
      review.fail('review.window.error.close', error);
    }
  }

  async function view(summary: ReviewCaptureSummary | null): Promise<void> {
    if (summary === null) {
      viewing.value = null;
      return;
    }
    try {
      viewing.value = await ctx().core.review.captures.get({ captureId: summary.id });
    } catch (error) {
      review.fail('review.capture.error.get', error);
    }
  }

  async function remove(shown: Pick<ReviewCapture, 'id'>): Promise<void> {
    const c = ctx();
    const confirmed = await c.dialogs.confirm({
      title: c.i18n.t('review.capture.removeTitle'),
      message: c.i18n.t('review.capture.removeMessage'),
      confirmLabel: c.i18n.t('review.capture.removeConfirm'),
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await c.core.review.captures.remove({ captureId: shown.id });
      captures.value = captures.value.filter((kept) => kept.id !== shown.id);
      if (viewing.value?.id === shown.id) viewing.value = null;
    } catch (error) {
      review.fail('review.capture.error.remove', error);
    }
  }

  function dropOverlay(): void {
    if (overlayTimer !== null) clearTimeout(overlayTimer);
    overlayTimer = null;
    overlay.value = null;
    overlayName.value = null;
    overlayImage = null;
  }

  /** Sends the mock-up as it is now; a refusal (the core walks the image as evidence) is a toast. */
  async function sendOverlay(): Promise<void> {
    const shown = browser.value;
    const state = overlay.value;
    if (!shown || !state || overlayImage === null) return;
    try {
      await ctx().core.review.browser.overlay({ browserId: shown.id, image: overlayImage, ...state });
      patch(shown.id, { overlay: true });
    } catch (error) {
      const reason = refusalOf(error);
      dropOverlay();
      if (reason)
        ctx().toasts.show({ kind: 'error', title: ctx().i18n.t(`review.evidence.refused.${reason}`) });
      else review.fail('review.overlay.error', error);
    }
  }

  /** Overlay a mock-up…: a PNG, JPEG or WebP, checked here for quick feedback; the core decides from the bytes. */
  async function showOverlay(file: File): Promise<void> {
    const refused = quickRefusal(file);
    if (refused) {
      ctx().toasts.show({
        kind: 'error',
        title: ctx().i18n.t(`review.evidence.refused.${refused}`),
        reason: file.name,
      });
      return;
    }
    overlayImage = await toBase64(file);
    overlayName.value = file.name;
    overlay.value = { opacity: 0.5, offset: { x: 0, y: 0 }, follow: true, blend: 'normal', visible: true };
    await sendOverlay();
  }

  /** Opacity, nudge, Follow, Difference or show/hide: shown at once here, sent once the tester pauses (the image goes with each). */
  function adjustOverlay(change: Partial<OverlayState>): void {
    const state = overlay.value;
    if (!state) return;
    const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
    const offset = change.offset ?? state.offset;
    overlay.value = {
      opacity: Math.round(clamp(change.opacity ?? state.opacity, 0.1, 0.9) * 100) / 100,
      offset: { x: clamp(offset.x, -OFFSET_MAX, OFFSET_MAX), y: clamp(offset.y, -OFFSET_MAX, OFFSET_MAX) },
      follow: change.follow ?? state.follow,
      blend: change.blend ?? state.blend,
      visible: change.visible ?? state.visible,
    };
    if (overlayTimer !== null) clearTimeout(overlayTimer);
    overlayTimer = setTimeout(() => {
      overlayTimer = null;
      void sendOverlay();
    }, OVERLAY_SEND_MS);
  }

  async function removeOverlay(): Promise<void> {
    const shown = browser.value;
    dropOverlay();
    if (!shown) return;
    try {
      await ctx().core.review.browser.overlay({ browserId: shown.id, off: true });
      patch(shown.id, { overlay: false });
    } catch (error) {
      review.fail('review.overlay.error', error);
    }
  }

  /** What main says happened in one of the session's windows: the strip follows it. */
  function changed(change: Change): void {
    const shown = opened.value.find((found) => found.id === change.browserId);
    if (!shown) return;
    switch (change.reason) {
      case 'navigated':
        crash(shown.id, false);
        if (change.url === undefined) return;
        if (change.side === 'base' && shown.base) put({ ...shown, base: { ...shown.base, url: change.url } });
        else put({ ...shown, url: change.url });
        return;
      case 'blocked': {
        if (change.host === undefined || change.port === undefined) return;
        const tried = { host: change.host, port: change.port };
        const key = hostKey(tried);
        const seen = shown.blocked.find((blocked) => hostKey(blocked) === key);
        put({
          ...shown,
          blocked: [
            { ...tried, count: (seen?.count ?? 0) + 1 },
            ...shown.blocked.filter((blocked) => hostKey(blocked) !== key),
          ].slice(0, BROWSER_BLOCKED_MAX),
        });
        if (change.url?.startsWith('https:')) popups.value = { ...popups.value, [key]: change.url };
        return;
      }
      case 'captureRequested':
        pick(shown.id);
        void capture();
        return;
      case 'crashed':
        crash(shown.id, true);
        return;
      case 'closed':
        drop(shown.id);
        return;
    }
  }

  function listen(feature: FeatureContext): () => void {
    const offs = [
      watch(
        () => sessions.session?.id ?? null,
        () => {
          focusedStep.value = null;
          viewing.value = null;
          void find();
        },
        { immediate: true },
      ),
      // A capture or a deleted one changes the session's evidence: the list again, also for another window's.
      watch(
        () => evidenceKey(sessions.session),
        () => void loadCaptures(),
        { immediate: true },
      ),
      // The personas follow the session's site: none until it has run.
      watch(
        () => {
          const session = sessions.session;
          return session?.target.kind === 'site' ? `${session.id}\n${session.target.siteId ?? ''}` : null;
        },
        () => void loadPersonas(),
        { immediate: true },
      ),
      feature.core.on('review.browser.changed', (change) => changed(change)),
    ];
    return () => {
      for (const off of offs) off();
    };
  }

  const forStep = (stepId: string): ReviewCaptureSummary[] =>
    captures.value.filter((kept) => kept.stepId === stepId);

  return {
    browser,
    opened,
    personas,
    crashed,
    notCovered,
    popups,
    captures,
    viewing,
    focusedStep,
    overlay,
    overlayName,
    open,
    pick,
    windowOf,
    sync,
    showOverlay,
    adjustOverlay,
    removeOverlay,
    navigate,
    allow,
    allowRefused,
    capture,
    close,
    view,
    remove,
    forStep,
    listen,
  };
});
