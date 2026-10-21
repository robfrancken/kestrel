import {
  toSuiteError,
  type BaseChecklists,
  type ChecklistChoice,
  type CORE_METHODS,
  type ParamsOf,
  type PullDetail,
  type RepoRef,
  type ReviewSession,
  type ReviewSubmission,
  type ReviewTarget,
  type StepResult,
  type SubmitPreview,
  type SuiteError,
  type Verdict,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { useWorkspaceStore } from '#app/shell/stores/workspace';
import { checklistChoiceOf, defaultChecklistChoice, extraStepTitles, sameRepo } from '../composables/model';
import { useReviewStore } from './review';

// The pull request in the session panel (review design §3.5, §4.1): its detail, its base branch's checklists, the
// checklist the next session starts with, and the user's current session on it, with what changes that session (a
// result, a note, the target, the browser, the tester's own steps) and what signs it off (preview, post, retry).

type SessionPatch = ParamsOf<typeof CORE_METHODS, 'review.sessions.update'>['patch'];

export const useSessionStore = defineStore('review.session', () => {
  const review = useReviewStore();
  const workspace = useWorkspaceStore();
  const core = (): ReturnType<typeof review.context>['core'] => review.context().core;

  const detail = shallowRef<PullDetail | null>(null);
  const detailError = shallowRef<SuiteError | null>(null);
  const checklists = shallowRef<BaseChecklists | null>(null);
  /** The checklist the next session starts with. */
  const choice = shallowRef<ChecklistChoice>({ kind: 'builtIn' });
  const session = shallowRef<ReviewSession | null>(null);
  const finishOpen = shallowRef(false);
  let openRequest = 0;

  function clear(): void {
    openRequest++;
    detail.value = null;
    detailError.value = null;
    checklists.value = null;
    session.value = null;
    finishOpen.value = false;
  }

  /** Opens a pull request with its base branch's checklists and the user's current session (§2.1 items 4–6). */
  async function open(number: number): Promise<void> {
    const repo = review.repository;
    if (repo === null) return;
    review.select(number);
    clear();
    const mine = openRequest;
    try {
      const found = await core().review.pulls.get({ repository: repo, number });
      if (mine !== openRequest) return;
      detail.value = found;
      const [lists, current] = await Promise.all([
        core().review.checklists.list({ repository: repo, baseRef: found.baseRef }),
        found.lastSession ? core().review.sessions.get({ sessionId: found.lastSession.id }) : null,
      ]);
      if (mine !== openRequest) return;
      checklists.value = lists;
      choice.value = lists.problem === null ? defaultChecklistChoice(lists) : { kind: 'builtIn' };
      session.value = current?.state === 'superseded' ? null : current;
    } catch (error) {
      if (mine === openRequest) detailError.value = toSuiteError(error);
    }
  }

  async function reload(): Promise<void> {
    const shown = session.value;
    if (!shown) return;
    const mine = openRequest;
    const fresh = await core().review.sessions.get({ sessionId: shown.id });
    if (mine === openRequest && session.value?.id === shown.id) session.value = fresh;
  }

  /** The pull request and its session again (a moved head shows as the head-moved banner). */
  async function refresh(): Promise<void> {
    const shown = detail.value;
    if (!shown) return;
    const fresh = await core().review.pulls.get({ repository: shown.repository, number: shown.number });
    if (detail.value?.number === fresh.number) detail.value = fresh;
    await reload();
  }

  /** The Project a session records (§3.8): the window's, when the pull request is in its repository. */
  function projectFields(repo: RepoRef): { projectId?: string; environmentKey?: string } {
    const active = workspace.activeProject;
    if (review.projectId === null || !active || !sameRepo(repo, review.projectRepo)) return {};
    return { projectId: active.projectId, environmentKey: active.environmentKey };
  }

  /** Starts a session at the head (it pins the tested commit), or `restart`s it there (Start over). */
  async function start(checklist: ChecklistChoice = choice.value, restart = false): Promise<void> {
    const repo = review.repository;
    const pull = detail.value;
    if (repo === null || pull === null) return;
    const mine = openRequest;
    try {
      let started = await core().review.sessions.start({
        repository: repo,
        number: pull.number,
        checklist,
        ...projectFields(repo),
        ...(restart ? { restart: true } : {}),
      });
      if (review.browser !== null && started.environment.browser === null)
        started = await core().review.sessions.update({
          sessionId: started.id,
          patch: { environment: { browser: review.browser } },
        });
      if (mine === openRequest) session.value = started;
      void review.loadPulls();
    } catch (error) {
      review.fail('review.error.start', error);
    }
  }

  async function startOver(checklist?: ChecklistChoice): Promise<void> {
    const shown = session.value;
    await start(checklist ?? (shown ? checklistChoiceOf(shown) : choice.value), true);
    // A branch site goes on serving the pull request: the new session tests there too (WP 14.7).
    const fresh = session.value;
    if (shown?.target.kind === 'site' && fresh && fresh.id !== shown.id && fresh.target.kind === 'none')
      await setTarget(shown.target);
  }

  /** Records a result (null clears it) and, when given, the step's note. */
  async function setStep(stepId: string, result: StepResult | null, note?: string): Promise<void> {
    const shown = session.value;
    if (!shown) return;
    // Shown at once; the change event brings the core's copy back.
    session.value = {
      ...shown,
      steps: shown.steps.map((step) =>
        step.id === stepId ? { ...step, result, ...(note === undefined ? {} : { note }) } : step,
      ),
    };
    try {
      await core().review.sessions.setStep({
        sessionId: shown.id,
        stepId,
        result,
        ...(note === undefined ? {} : { note }),
      });
    } catch (error) {
      review.fail('review.error.saveStep', error);
      await reload().catch(() => undefined);
    }
  }

  const setNote = (stepId: string, note: string): Promise<void> =>
    setStep(stepId, session.value?.steps.find((step) => step.id === stepId)?.result ?? null, note);

  async function update(patch: SessionPatch): Promise<void> {
    const shown = session.value;
    if (!shown) return;
    try {
      const fresh = await core().review.sessions.update({ sessionId: shown.id, patch });
      if (session.value?.id === shown.id) session.value = fresh;
    } catch (error) {
      review.fail('review.error.update', error);
    }
  }

  const setTarget = (target: ReviewTarget): Promise<void> => update({ target });

  /** The browser goes with the results, and is remembered for the next session. */
  async function setBrowser(name: string | null): Promise<void> {
    review.rememberBrowser(name);
    if (session.value) await update({ environment: { browser: name } });
  }

  const addStep = (title: string): Promise<void> =>
    update({ extraSteps: [...extraStepTitles(session.value?.steps ?? []), title] });

  // Signing off (§3.5): preview exactly what will be posted, then post that preview by its hash.
  const sessionId = (): string => session.value?.id ?? '';

  const preview = (verdict: Verdict, summary: string): Promise<SubmitPreview> =>
    core().review.submit.preview({ sessionId: sessionId(), verdict, summary });

  async function posted(submission: ReviewSubmission): Promise<ReviewSubmission> {
    await Promise.all([reload(), review.loadPulls()]).catch(() => undefined);
    return submission;
  }

  const post = async (previewHash: string, acknowledgeHeadMoved: boolean): Promise<ReviewSubmission> =>
    posted(
      await core().review.submit.post({
        sessionId: sessionId(),
        previewHash,
        ...(acknowledgeHeadMoved ? { acknowledge: ['headMoved' as const] } : {}),
      }),
    );

  const retry = async (submissionId: string): Promise<ReviewSubmission> =>
    posted(await core().review.submit.post({ sessionId: sessionId(), retry: submissionId }));

  return {
    detail,
    detailError,
    checklists,
    choice,
    session,
    finishOpen,
    clear,
    open,
    reload,
    refresh,
    projectFields,
    start,
    startOver,
    setStep,
    setNote,
    setTarget,
    setBrowser,
    addStep,
    preview,
    post,
    retry,
  };
});
