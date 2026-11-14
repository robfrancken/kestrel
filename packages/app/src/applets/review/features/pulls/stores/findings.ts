import {
  toSuiteError,
  type FindingPreview,
  type FindingTarget,
  type FindingTracking,
  type ReviewFinding,
  type ReviewFindingSummary,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef, watch } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { useReviewStore } from './review';
import { useSessionStore } from './session';

// Findings (capture and snapshot design §8.3, §14; WP 14.14b, REVIEW-26): the open session's findings and Track
// database changes, the finding being filed, and the one the finding view shows. A step focused for the first time
// starts its snapshot while tracking is on; its job's progress shows here and Cancel stops it. Posting goes through the
// core's preview first: the exact body (and an issue's title) and its warnings are on screen before Post, and Post sends
// that preview's hash, on a press only. A request opens in sites only while capture still holds it; otherwise the
// finding's own copy is what there is. A posted comment's or issue's page opens only through main's openExternal.

export const OPEN_REQUEST = 'sites.openRequest';
export const OPEN_DIFF = 'database.openSnapshotDiff';

/** The step a finding is being filed from. */
export interface Filing {
  stepId: string;
}

export const useFindingsStore = defineStore('review.findings', () => {
  const review = useReviewStore();
  const sessions = useSessionStore();
  const ctx = (): FeatureContext => review.context();

  const findings = shallowRef<ReviewFindingSummary[]>([]);
  const tracking = shallowRef<FindingTracking | null>(null);
  const filing = shallowRef<Filing | null>(null);
  const viewing = shallowRef<ReviewFinding | null>(null);
  /** The latest preview of the finding on screen; Post sends its hash. */
  const preview = shallowRef<FindingPreview | null>(null);
  /** The core's post refused the preview (it changed or expired): this is the new one. */
  const previewChanged = shallowRef(false);
  /**
   * Findings whose post failed after its request may have gone out: what it posted is unknown. It stays said, through a
   * new preview and a reopen, until a post of it succeeds or another window posts it: one more press could file a
   * duplicate (security reviews of #393 and #396).
   */
  const unsure = shallowRef<ReadonlySet<string>>(new Set());
  const postUnsure = computed(() => viewing.value !== null && unsure.value.has(viewing.value.id));
  function setUnsure(findingId: string, on: boolean): void {
    if (unsure.value.has(findingId) === on) return;
    const next = new Set(unsure.value);
    if (on) next.add(findingId);
    else next.delete(findingId);
    unsure.value = next;
  }
  const busy = shallowRef(false);
  /** The requests of the finding on screen that capture no longer holds: their copy shows instead. */
  const gone = shallowRef<ReadonlySet<string>>(new Set());
  /** Steps whose snapshot this window asked for, by session. */
  const started = new Map<string, Set<string>>();
  let loads = 0;

  async function load(): Promise<void> {
    const session = sessions.session;
    const mine = ++loads;
    if (!session) {
      findings.value = [];
      tracking.value = null;
      return;
    }
    try {
      const [listed, tracked] = await Promise.all([
        ctx().core.review.findings.list({ sessionId: session.id }),
        ctx().core.review.findings.tracking({ sessionId: session.id }),
      ]);
      if (mine !== loads) return;
      findings.value = listed;
      tracking.value = tracked;
    } catch (error) {
      if (mine === loads) review.fail('review.finding.error.list', error);
    }
  }

  async function track(on: boolean): Promise<void> {
    const session = sessions.session;
    if (!session) return;
    try {
      tracking.value = await ctx().core.review.findings.track({ sessionId: session.id, on });
    } catch (error) {
      review.fail('review.finding.error.track', error);
    }
  }

  /** A step's row has the focus: the first time, its snapshot starts while the session tracks database changes. */
  async function stepFocused(stepId: string): Promise<void> {
    const session = sessions.session;
    if (!session || session.state === 'superseded' || tracking.value?.on !== true) return;
    const asked = started.get(session.id) ?? new Set<string>();
    started.set(session.id, asked);
    if (asked.has(stepId)) return;
    asked.add(stepId);
    try {
      tracking.value = await ctx().core.review.findings.stepStarted({ sessionId: session.id, stepId });
    } catch (error) {
      asked.delete(stepId);
      review.fail('review.finding.error.track', error);
    }
  }

  /** Cancel on the step's snapshot: its job stops, and the step is filed without a diff. */
  async function cancelSnapshot(): Promise<void> {
    const jobId = tracking.value?.step?.jobId;
    if (!jobId) return;
    try {
      await ctx().core.jobs.cancel({ jobId });
    } catch (error) {
      review.fail('review.finding.error.cancel', error);
    }
  }

  function fileFrom(stepId: string): void {
    filing.value = { stepId };
  }

  /** File: the finding with the step's newest screenshot and capture; the finding view then shows it. */
  async function create(title: string, description: string): Promise<boolean> {
    const session = sessions.session;
    const shown = filing.value;
    if (!session || !shown || busy.value) return false;
    busy.value = true;
    try {
      const made = await ctx().core.review.findings.create({
        sessionId: session.id,
        stepId: shown.stepId,
        title: title.trim(),
        ...(description.trim() === '' ? {} : { description }),
      });
      filing.value = null;
      show(made);
      void load();
      return true;
    } catch (error) {
      review.fail('review.finding.error.create', error);
      return false;
    } finally {
      busy.value = false;
    }
  }

  function show(finding: ReviewFinding | null): void {
    viewing.value = finding;
    preview.value = null;
    previewChanged.value = false;
    gone.value = new Set();
  }

  /** The finding view, and nothing else: review.openFinding opens no request or diff of it. */
  async function open(findingId: string): Promise<void> {
    try {
      show(await ctx().core.review.findings.get({ findingId }));
    } catch (error) {
      review.fail('review.finding.error.open', error);
    }
  }

  const close = (): void => show(null);

  /** What posting as `as` would send, exactly, with its hash; nothing is posted. */
  async function previewAs(as: FindingTarget): Promise<void> {
    const finding = viewing.value;
    if (!finding) return;
    try {
      const made = await ctx().core.review.findings.preview({ findingId: finding.id, as });
      // The view moved on to another finding, or closed, while it was asked for (#396, 3).
      if (viewing.value?.id !== finding.id) return;
      preview.value = made;
      previewChanged.value = false;
    } catch (error) {
      review.fail('review.finding.error.preview', error);
    }
  }

  /** Post, on a press: the preview on screen by its hash. A preview that changed is shown again instead. */
  async function post(): Promise<void> {
    const finding = viewing.value;
    const shown = preview.value;
    if (!finding || !shown || busy.value) return;
    busy.value = true;
    try {
      await ctx().core.review.findings.post({ findingId: finding.id, previewHash: shown.previewHash });
    } catch (error) {
      const { code } = toSuiteError(error);
      if (code === 'PREVIEW_REQUIRED') {
        await previewAs(shown.as);
        previewChanged.value = preview.value !== null;
        return;
      }
      review.fail('review.finding.error.post', error);
      // Refused before anything went out (no permission, issues off, too many posts): the preview stands. Otherwise
      // it may have been posted: the tester checks, then previews again; nothing is retried.
      if (code !== 'REMOTE_FORBIDDEN' && code !== 'INVALID_INPUT') {
        preview.value = null;
        setUnsure(finding.id, true);
      }
      return;
    } finally {
      busy.value = false;
    }
    // Posted: what follows is the finding read again, outside the post's own failure handling (#396, 4).
    setUnsure(finding.id, false);
    preview.value = null;
    const c = ctx();
    c.toasts.show({ kind: 'success', title: c.i18n.t(`review.finding.posted.${shown.as}`) });
    if (viewing.value?.id === finding.id) await open(finding.id);
  }

  async function remove(): Promise<void> {
    const finding = viewing.value;
    if (!finding) return;
    const c = ctx();
    const confirmed = await c.dialogs.confirm({
      title: c.i18n.t('review.finding.removeTitle'),
      message: c.i18n.t('review.finding.removeMessage', { title: finding.title }),
      confirmLabel: c.i18n.t('review.finding.remove'),
    });
    if (!confirmed) return;
    try {
      await c.core.review.findings.remove({ findingId: finding.id });
      show(null);
      void load();
    } catch (error) {
      review.fail('review.finding.error.remove', error);
    }
  }

  /** Open in sites, while capture still holds the request; otherwise its copy in the finding is what shows. */
  async function openRequest(requestId: string): Promise<void> {
    try {
      await ctx().core.capture.requests.get({ requestId });
    } catch {
      gone.value = new Set([...gone.value, requestId]);
      return;
    }
    review.runCommand(OPEN_REQUEST, { payload: { requestId } });
  }

  function openDiff(): void {
    const diff = viewing.value?.diff;
    if (diff) review.runCommand(OPEN_DIFF, { payload: { diffId: diff.id } });
  }

  /** A posted comment's or issue's page, through main's openExternal (https only). */
  const openPosted = (url: string): Promise<void> => review.openLink(url);

  function listen(feature: FeatureContext): () => void {
    const offs = [
      watch(
        () => sessions.session?.id ?? null,
        () => {
          filing.value = null;
          // Another session's finding, or its preview, never stays on screen with Post (#396, 2).
          show(null);
          void load();
        },
        { immediate: true },
      ),
      // Whether database changes can be tracked follows the session's target (a branch site's, or not).
      watch(
        () => JSON.stringify(sessions.session?.target ?? null),
        (now, before) => {
          if (before !== undefined && now !== before) void load();
        },
      ),
      feature.core.on('review.findings.changed', ({ sessionId, findingId, reason }) => {
        // Posted from another window: what that post did is known now.
        if (reason === 'posted' && findingId !== null) setUnsure(findingId, false);
        if (sessionId !== sessions.session?.id) return;
        void load();
        if (findingId === null || findingId !== viewing.value?.id) return;
        if (reason === 'removed') show(null);
        else if (reason === 'posted') void open(findingId);
      }),
      // The step's snapshot job: its progress, and its end.
      feature.core.on('job.progress', ({ jobId, processed, total }) => {
        const shown = tracking.value;
        if (!shown?.step || shown.step.jobId !== jobId || !total) return;
        tracking.value = { ...shown, step: { ...shown.step, progress: Math.min(1, processed / total) } };
      }),
      feature.core.on('job.finished', ({ jobId }) => {
        if (tracking.value?.step?.jobId === jobId) void load();
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }

  return {
    findings,
    tracking,
    filing,
    viewing,
    preview,
    previewChanged,
    postUnsure,
    busy,
    gone,
    load,
    track,
    stepFocused,
    cancelSnapshot,
    fileFrom,
    create,
    open,
    close,
    previewAs,
    post,
    remove,
    openRequest,
    openDiff,
    openPosted,
    listen,
  };
});
