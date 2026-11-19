import {
  toSuiteError,
  type BaseChecklists,
  type ChecklistChoice,
  type CORE_METHODS,
  type ParamsOf,
  type PullDetail,
  type PullPreflight,
  type RepoRef,
  type ReviewRole,
  type ReviewSession,
  type StepSuggestion,
  type ReviewSubmission,
  type ReviewTarget,
  type SessionComparison,
  type StepResult,
  type SubmitPreview,
  type SuiteError,
  type Verdict,
  type WithdrawPreview,
  type WithdrawRecord,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef, watch } from 'vue';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import {
  baseChanged,
  checklistChoiceOf,
  defaultChecklistChoice,
  extraStepsOf,
  headMoved,
  repoKey,
  sameRepo,
  sha7,
} from '../composables/model';
import { hostKey } from '../composables/nouns';
import { useReviewStore } from './review';

// The pull request in the session panel (review design §3.5, §4.1): its detail, its base branch's checklists, the
// checklist the next session starts with, and the user's current session on it, with what changes that session (a
// result, a note, the target, the browser, the tester's own steps) and what signs it off (preview, post, retry).
// Review Phase 2 plan §3.1–§3.2 (PR 9): when the head moved or the base changed, what changed since the tested commit
// (review.sessions.compare), Update (review.sessions.updateHead), and withdrawing the QA check after a retarget.
// Review Phase 2 plan §3.5–§3.8: preflight's warnings for the check the session posts, whether the pull request's
// checkboxes become steps, Copy link, and Deploy this… after an Approve.

const TEST_PULL_REQUEST = 'review.testPullRequest';
const DEPLOY = 'deploy.deploy';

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
  /** The finish dialog's verdict and note, kept when it closes unposted (Keep testing) until a sign-off is posted. */
  const finishDraft = shallowRef<{ sessionId: string; verdict: Verdict; summary: string } | null>(null);
  /** What changed since the tested commit, while the head moved or the base changed; null otherwise or unknown. */
  const comparison = shallowRef<SessionComparison | null>(null);
  const withdrawOpen = shallowRef(false);
  /** What the tester should know before testing (§3.5); null until read, or when it can't be. */
  const preflight = shallowRef<PullPreflight | null>(null);
  /** Whether the next session takes the pull request's checkboxes as steps (§3.6). */
  const pullSteps = shallowRef(true);
  /** Phase 3 plan §3.2.3: the mode the next session starts in, whose steps it keeps; the setting review.mode first. */
  const settings = useSettingsStore();
  const mode = shallowRef<ReviewRole>(settings.settings['review.mode']);
  /** An exploratory session's wrap-up dialog (§3.2.1), which Finish… opens in place of the sign-off. */
  const wrapUpOpen = shallowRef(false);
  let openRequest = 0;

  function clear(): void {
    openRequest++;
    detail.value = null;
    detailError.value = null;
    checklists.value = null;
    session.value = null;
    finishOpen.value = false;
    withdrawOpen.value = false;
    preflight.value = null;
    pullSteps.value = true;
    mode.value = settings.settings['review.mode'];
    wrapUpOpen.value = false;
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

  /** Back to the list of pull requests (UI design pass, board AirSession's "← Pull requests"). */
  function close(): void {
    clear();
    review.select(null);
  }

  /** The check the session posts, else the one the chosen checklist would: what preflight compares. */
  const check = computed((): string | null => {
    if (session.value) return session.value.checklist.check;
    const lists = checklists.value;
    if (!lists) return null;
    const picked = choice.value;
    return picked.kind === 'file'
      ? (lists.checklists.find((list) => list.id === picked.id)?.check ?? lists.check)
      : lists.check;
  });

  /** Preflight reads only and never fails the panel: a read it can't make shows no warnings. */
  async function loadPreflight(): Promise<void> {
    const pull = detail.value;
    const name = check.value;
    if (!pull || name === null) return;
    const mine = openRequest;
    try {
      const found = await core().review.preflight({
        repository: pull.repository,
        number: pull.number,
        check: name,
      });
      if (mine === openRequest && detail.value?.number === pull.number) preflight.value = found;
    } catch {
      if (mine === openRequest) preflight.value = null;
    }
  }
  watch(
    () =>
      detail.value && check.value
        ? `${repoKey(detail.value.repository)}#${detail.value.number}:${check.value}`
        : null,
    (key) => key !== null && void loadPreflight(),
  );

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
  async function start(
    checklist: ChecklistChoice = choice.value,
    restart = false,
    inMode: ReviewRole = mode.value,
  ): Promise<void> {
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
        ...(pullSteps.value ? {} : { pullSteps: false }),
        mode: inMode,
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

  /** Start over at the head, with another checklist or in another mode when given, else the session's own. */
  async function startOver(checklist?: ChecklistChoice, inMode?: ReviewRole): Promise<void> {
    const shown = session.value;
    await start(
      checklist ?? (shown ? checklistChoiceOf(shown) : choice.value),
      true,
      inMode ?? shown?.mode ?? mode.value,
    );
    // A branch site goes on serving the pull request: the new session tests there too (WP 14.7).
    const fresh = session.value;
    if (shown?.target.kind === 'site' && fresh && fresh.id !== shown.id && fresh.target.kind === 'none')
      await setTarget(shown.target);
  }

  /**
   * Start over at the head (UI clarity audit items 52–53): the head-moved banner, the branch site's press and the
   * palette all ask first, as the checklist switch does, naming the commit the new session starts at: the pull
   * request's head, whatever commit the branch site serves.
   */
  async function askStartOver(): Promise<void> {
    const shown = session.value;
    if (!shown) return;
    const { dialogs, i18n } = review.context();
    const head = sha7(shown.headSha);
    // The GitLab wording exists for this message, so `te` need not ask.
    const message = hostKey('review.startOver.message', { kind: review.hostKind }, () => true);
    const confirmed = await dialogs.confirm({
      title: i18n.t('review.startOver.title', { head }),
      message: i18n.t(message, { head }),
      confirmLabel: i18n.t('review.startOver.confirm'),
    });
    if (confirmed) await startOver();
  }

  /** Records a result (null clears it) and, when given, the step's note. */
  async function setStep(stepId: string, result: StepResult | null, note?: string): Promise<void> {
    const shown = session.value;
    if (!shown) return;
    // Shown at once; the change event brings the core's copy back. Setting a step clears Update's marks (§3.1).
    session.value = {
      ...shown,
      steps: shown.steps.map((step) =>
        step.id === stepId
          ? { ...step, result, ...(note === undefined ? {} : { note }), retest: false, previous: null }
          : step,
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
    update({ extraSteps: [...extraStepsOf(session.value?.steps ?? []), title] });

  /** Plan §3.2.4: an AI suggestion the tester chose, as their own step, marked suggested. */
  const addSuggested = (suggestion: StepSuggestion): Promise<void> =>
    update({ extraSteps: [...extraStepsOf(session.value?.steps ?? []), { ...suggestion, suggested: true }] });

  /** Copy link (§3.8): a link that opens this pull request for testing, with the session's Project. */
  async function copyLink(): Promise<void> {
    const pull = detail.value;
    if (!pull) return;
    const shown = session.value;
    const project =
      shown && shown.projectId !== null
        ? {
            projectId: shown.projectId,
            ...(shown.environmentKey === null ? {} : { environmentKey: shown.environmentKey }),
          }
        : projectFields(pull.repository);
    const c = review.context();
    try {
      await c.links.copy(TEST_PULL_REQUEST, { ...project, payload: { pr: pull.url } });
      c.toasts.show({ kind: 'success', title: c.i18n.t('review.toast.linkCopied') });
    } catch (error) {
      review.fail('review.error.copyLink', error);
    }
  }

  /**
   * Deploy this… (§3.7): an Approve was posted for `sha`, so deploy's sheet opens with it. It needs the window's Project
   * for the pull request's repository and the deploy applet's command; it runs nothing itself, and the sheet asks for
   * the rest.
   */
  const deployProject = (): { projectId?: string; environmentKey?: string } =>
    session.value && review.hasCommand(DEPLOY) ? projectFields(session.value.repository) : {};

  async function deploy(sha: string): Promise<void> {
    const project = deployProject();
    if (project.projectId === undefined) return;
    finishOpen.value = false;
    try {
      await review.context().commands.execute('app.switchApplet', { appletId: 'deploy' });
      await review.context().commands.execute(DEPLOY, { ...project, payload: { ref: sha } });
    } catch (error) {
      review.fail('review.error.deploy', error);
    }
  }

  /**
   * The comparison for the banner. Asked again when the session, its head or its base changes; a failure leaves the
   * banner's Phase 1 line (the core's errors show when the tester presses Update).
   */
  async function loadComparison(): Promise<void> {
    const shown = session.value;
    if (!shown || !(headMoved(shown) || baseChanged(shown))) {
      comparison.value = null;
      return;
    }
    try {
      const found = await core().review.sessions.compare({ sessionId: shown.id });
      const now = session.value;
      if (now?.id === shown.id && now.headSha === found.headSha) comparison.value = found;
    } catch {
      if (session.value?.id === shown.id) comparison.value = null;
    }
  }
  watch(
    () => {
      const shown = session.value;
      return shown ? `${shown.id} ${shown.headSha} ${shown.currentBaseRef} ${shown.state}` : '';
    },
    () => void loadComparison(),
  );

  /** Update: a new session at the head, carrying the results that still hold (the core decides which). */
  async function updateHead(): Promise<void> {
    const shown = session.value;
    if (!shown) return;
    try {
      const fresh = await core().review.sessions.updateHead({ sessionId: shown.id });
      if (session.value?.id === shown.id || session.value?.state === 'superseded') session.value = fresh;
      void review.loadPulls();
    } catch (error) {
      review.fail('review.error.updateHead', error);
    }
  }

  // Signing off (§3.5): preview exactly what will be posted, then post that preview by its hash.
  const sessionId = (): string => session.value?.id ?? '';

  // Withdrawing the QA check (§3.2): preview the failure record, then post exactly that preview by its hash.
  const previewWithdraw = (): Promise<WithdrawPreview> =>
    core().review.withdraw.preview({ sessionId: sessionId() });

  async function postWithdraw(previewHash: string): Promise<WithdrawRecord> {
    const posted = await core().review.withdraw.post({ sessionId: sessionId(), previewHash });
    void review.loadPulls();
    return posted;
  }

  const preview = (verdict: Verdict, summary: string): Promise<SubmitPreview> =>
    core().review.submit.preview({ sessionId: sessionId(), verdict, summary });

  async function posted(submission: ReviewSubmission): Promise<ReviewSubmission> {
    finishDraft.value = null;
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
    finishDraft,
    comparison,
    withdrawOpen,
    preflight,
    pullSteps,
    mode,
    wrapUpOpen,
    clear,
    open,
    close,
    reload,
    refresh,
    projectFields,
    start,
    startOver,
    askStartOver,
    setStep,
    setNote,
    setTarget,
    setBrowser,
    addStep,
    addSuggested,
    preview,
    post,
    retry,
    updateHead,
    previewWithdraw,
    postWithdraw,
    copyLink,
    deployProject,
    deploy,
  };
});
