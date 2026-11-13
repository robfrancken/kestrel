import {
  BROWSER_BLOCKED_MAX,
  toSuiteError,
  type BrowserChangeReason,
  type BrowserHost,
  type OverlayBlend,
  type ReviewBrowser,
  type ReviewCapture,
  type ReviewCaptureSummary,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef, watch } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { evidenceKey, quickRefusal, refusalOf, toBase64 } from '../composables/evidence';
import { captureStepId, hostKey } from '../composables/window';
import { useReviewStore } from './review';
import { useSessionStore } from './session';

// The open session's review window (review Phase 3 plan §3.1.1, PR 10, REVIEW-18): the window's state as the core
// keeps it (its address with query values elided, its lists and what its page was refused), what main says happens in
// it (review.browser.changed), and the session's captures. Main shows the site; this window only drives it. Capture
// takes the step whose row last had the focus, else the first unanswered one; the capture list is refreshed from
// capture's answer, since the session's change event comes before the capture is listed (security review of #365).
// No proxy credential or login URL ever reaches this store: the core keeps them.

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
}

export const useReviewWindowStore = defineStore('review.window', () => {
  const review = useReviewStore();
  const sessions = useSessionStore();
  const ctx = (): FeatureContext => review.context();

  const browser = shallowRef<ReviewBrowser | null>(null);
  const crashed = shallowRef(false);
  /** The host a typed address needs allowed first. */
  const notCovered = shallowRef<string | null>(null);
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
    browser.value = null;
    crashed.value = false;
    notCovered.value = null;
    popups.value = {};
  }

  /** The asking window's review window for the open session, if one is open (after a reload too). */
  async function find(): Promise<void> {
    const session = sessions.session;
    forget();
    if (!session) return;
    try {
      const open = await ctx().core.review.browser.list();
      if (sessions.session?.id === session.id)
        browser.value = open.find((found) => found.sessionId === session.id) ?? null;
    } catch {
      // Nothing open: Open in review window is offered.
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

  async function open(): Promise<void> {
    const session = sessions.session;
    if (!session) return;
    try {
      browser.value = await ctx().core.review.browser.open({ sessionId: session.id });
      crashed.value = false;
    } catch (error) {
      review.fail('review.window.error.open', error);
    }
  }

  async function navigate(to: { url: string } | 'back' | 'forward' | 'reload'): Promise<void> {
    const shown = browser.value;
    if (!shown) return;
    notCovered.value = null;
    try {
      await ctx().core.review.browser.navigate({ browserId: shown.id, to });
      if (to === 'reload') crashed.value = false;
    } catch (error) {
      const e = toSuiteError(error);
      const host = (e.data as { reason?: unknown; host?: unknown } | undefined) ?? {};
      if (e.code === 'INVALID_INPUT' && host.reason === 'notCovered' && typeof host.host === 'string')
        notCovered.value = host.host;
      else review.fail('review.window.error.navigate', error);
    }
  }

  async function allow(host: BrowserHost, remember: boolean): Promise<void> {
    const shown = browser.value;
    if (!shown) return;
    try {
      browser.value = await ctx().core.review.browser.allow({
        browserId: shown.id,
        host: host.host,
        port: host.port,
        remember,
      });
    } catch (error) {
      review.fail('review.window.error.allow', error);
    }
  }

  async function capture(): Promise<void> {
    const shown = browser.value;
    const session = sessions.session;
    if (!shown || !session) return;
    const stepId = captureStepId(session.steps, focusedStep.value);
    if (stepId === null) return;
    try {
      const { capture: taken } = await ctx().core.review.browser.capture({ browserId: shown.id, stepId });
      // A list already on its way was read before this capture was stored: this answer wins.
      loads++;
      captures.value = [...captures.value.filter((kept) => kept.id !== taken.id), taken];
      const title = session.steps.find((step) => step.id === stepId)?.title ?? stepId;
      ctx().toasts.show({ kind: 'success', title: ctx().i18n.t('review.capture.taken', { step: title }) });
    } catch (error) {
      review.fail('review.capture.error.take', error);
    }
  }

  async function close(): Promise<void> {
    const shown = browser.value;
    if (!shown) return;
    try {
      await ctx().core.review.browser.close({ browserId: shown.id });
      forget();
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
      browser.value = browser.value ? { ...browser.value, overlay: true } : null;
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
      browser.value = browser.value ? { ...browser.value, overlay: false } : null;
    } catch (error) {
      review.fail('review.overlay.error', error);
    }
  }

  /** What main says happened in the window: the strip follows it. */
  function changed(change: Change): void {
    const shown = browser.value;
    if (!shown || shown.id !== change.browserId) return;
    switch (change.reason) {
      case 'navigated':
        crashed.value = false;
        if (change.url !== undefined) browser.value = { ...shown, url: change.url };
        return;
      case 'blocked': {
        if (change.host === undefined || change.port === undefined) return;
        const tried = { host: change.host, port: change.port };
        const key = hostKey(tried);
        const seen = shown.blocked.find((blocked) => hostKey(blocked) === key);
        browser.value = {
          ...shown,
          blocked: [
            { ...tried, count: (seen?.count ?? 0) + 1 },
            ...shown.blocked.filter((blocked) => hostKey(blocked) !== key),
          ].slice(0, BROWSER_BLOCKED_MAX),
        };
        if (change.url?.startsWith('https:')) popups.value = { ...popups.value, [key]: change.url };
        return;
      }
      case 'captureRequested':
        void capture();
        return;
      case 'crashed':
        crashed.value = true;
        return;
      case 'closed':
        forget();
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
    crashed,
    notCovered,
    popups,
    captures,
    viewing,
    focusedStep,
    overlay,
    overlayName,
    open,
    showOverlay,
    adjustOverlay,
    removeOverlay,
    navigate,
    allow,
    capture,
    close,
    view,
    remove,
    forStep,
    listen,
  };
});
