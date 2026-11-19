import {
  DEFAULT_GITLAB_HOST,
  parsePullText,
  repoSlug,
  suiteError,
  toSuiteError,
  type Account,
  type AccountKind,
  type PullFilter,
  type PullSummary,
  type RepoRef,
  type SuiteError,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef, watch } from 'vue';

import { scopedProjectId, useProjectScope } from '#app/shared/composables/project-scope';
import { switchProjectFirst } from '#app/shared/composables/switch-project';
import { errorText } from '#app/shared/error-text';
import { useSettingsStore } from '#app/shell/stores/settings';
import { DEFAULT_LAYOUT, plain, useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext, HandoffArgs } from '#app/shell/types';
import { repoKey, repositoryUnreachable, sameRepo, withRecent } from '../composables/model';
import { NOTHING_SAVED, parseSaved, type Saved } from '../composables/saved';
import { useSessionStore } from './session';

// The review applet's list (review design §4): the signed-in accounts, the repository on screen (the window's
// Project's, or one the user chose) and its open pull requests under a filter. The repository, the recent ones, the
// filter, the browser and the open pull request are saved in the window's `applets.review.data`. Lists refresh while
// the applet is on screen: every review.refreshMinutes and when the window gets the focus back (§3.1); the core
// answers from its ETag cache. The open pull request and its session are the session store's.

const APPLET = 'review';

/** Coalesces the session's change events (every step result sends one) into one reload. */
const SESSION_RELOAD_MS = 150;

export const useReviewStore = defineStore('review.pulls', () => {
  const workspace = useWorkspaceStore();
  const settings = useSettingsStore();
  // The session store is read lazily: it reads this one as it is set up.
  const sessions = (): ReturnType<typeof useSessionStore> => useSessionStore();

  let feature: FeatureContext | null = null;
  function context(): FeatureContext {
    if (!feature) throw suiteError('INTERNAL', 'The pulls feature is not set up');
    return feature;
  }

  /** Shows an error toast titled `title` (an i18n key); a cancelled action is no error. */
  function fail(title: string, error: unknown): void {
    const e = toSuiteError(error);
    if (e.code === 'CANCELLED' || e.code === 'PROMPT_CANCELLED') return;
    const c = context();
    c.toasts.show({ kind: 'error', title: c.i18n.t(title), reason: errorText(e, c.i18n) });
  }

  /** Opens a page in the user's browser through main, which opens https only. */
  async function openLink(url: string): Promise<void> {
    try {
      await context().platform.openExternal(url);
    } catch (error) {
      fail('review.error.open', error);
    }
  }

  /** Puts `text` on the clipboard, with a toast titled `done` (an i18n key), or `failed` when it couldn't. */
  async function copy(
    text: string,
    done = 'review.toast.copied',
    failed = 'review.error.copy',
  ): Promise<void> {
    const c = context();
    try {
      await c.platform.clipboard.writeText(text);
      c.toasts.show({ kind: 'success', title: c.i18n.t(done) });
    } catch (error) {
      fail(failed, error);
    }
  }

  // Commands of other features (the accounts feature's sign-in and Settings → Accounts), by id.
  const hasCommand = (id: string): boolean => context().commands.exists(id);
  function runCommand(id: string, args?: unknown): void {
    void context()
      .commands.execute(id, args)
      .catch(() => undefined);
  }

  const saved = shallowRef<Saved>(NOTHING_SAVED);
  function save(patch: Partial<Saved>): void {
    saved.value = { ...saved.value, ...patch };
    const part = workspace.applets[APPLET];
    workspace.applets = {
      ...workspace.applets,
      [APPLET]: { layout: part?.layout ?? structuredClone(DEFAULT_LAYOUT), data: plain(saved.value) },
    };
  }

  // Accounts (suite-level, RV2): the one for the repository's host signs every call.
  const accounts = shallowRef<Account[]>([]);
  async function loadAccounts(): Promise<void> {
    accounts.value = await context().core.accounts.list();
  }

  const scope = useProjectScope();
  /** The window's Project, while the Projects UI is on. */
  const projectId = computed(() => scopedProjectId(scope.value));
  const projectRepo = shallowRef<RepoRef | null>(null);
  /**
   * The repository whose pull requests the page lists. A Project is a workspace (UI design pass principle 9, UI-19):
   * with one open, its repository; under No project (or without Projects), the one the user chose.
   */
  const repository = computed(() => (projectId.value !== null ? projectRepo.value : saved.value.repository));
  const filter = computed(() => saved.value.filter);
  const recent = computed(() => saved.value.recent);
  const browser = computed(() => saved.value.browser);
  const selected = computed(() => saved.value.selected);

  /** The account for the repository's host, else the first one (the chip without a repository). */
  const account = computed(() => {
    const repo = repository.value;
    return repo ? (accounts.value.find((a) => a.host === repo.host) ?? null) : (accounts.value[0] ?? null);
  });
  const signedIn = computed(() => account.value !== null && account.value.state === 'ok');
  /** Review Phase 3 plan §3.3: the repository's code host, for its words (nouns.ts); gitlab.com's while signed out. */
  const hostKind = computed<AccountKind>(
    () => account.value?.kind ?? (repository.value?.host === DEFAULT_GITLAB_HOST ? 'gitlab' : 'github'),
  );

  /** The accounts feature's sign-in, for the repository's host. */
  const signIn = (): void =>
    runCommand('accounts.signIn', repository.value ? { host: repository.value.host } : {});

  const select = (number: number | null): void => {
    if (saved.value.selected !== number) save({ selected: number });
  };
  const rememberBrowser = (name: string | null): void => save({ browser: name });

  const pulls = shallowRef<PullSummary[]>([]);
  /**
   * The repository's open pull requests whatever the filter, for the stat tiles (hunt 6, design question 4): the list
   * itself when it shows them all, else a second request that, should it fail, leaves the tiles counting the list.
   */
  const allPulls = shallowRef<PullSummary[]>([]);
  const pullsError = shallowRef<SuiteError | null>(null);
  const loadingPulls = shallowRef(false);
  let pullsRequest = 0;

  async function loadPulls(): Promise<void> {
    const mine = ++pullsRequest;
    const repo = repository.value;
    if (repo === null || !signedIn.value) {
      pulls.value = [];
      allPulls.value = [];
      pullsError.value = null;
      return;
    }
    loadingPulls.value = true;
    try {
      const core = context().core;
      const shown = filter.value;
      const [list, all] = await Promise.all([
        core.review.pulls.list({ repository: repo, filter: shown }),
        shown === 'all'
          ? null
          : core.review.pulls.list({ repository: repo, filter: 'all' }).catch(() => null),
      ]);
      if (mine !== pullsRequest) return;
      pulls.value = list;
      allPulls.value = all ?? list;
      pullsError.value = null;
    } catch (error) {
      if (mine !== pullsRequest) return;
      pulls.value = [];
      allPulls.value = [];
      pullsError.value = toSuiteError(error);
      // A repository that isn't there, or that the account can't see, leaves Recent: it would only lead back here.
      if (repositoryUnreachable(pullsError.value) && saved.value.recent.some((r) => sameRepo(r, repo)))
        save({ recent: saved.value.recent.filter((r) => !sameRepo(r, repo)) });
    } finally {
      if (mine === pullsRequest) loadingPulls.value = false;
    }
  }

  // The repository and the filter.
  const chooseOpen = shallowRef(false);

  /**
   * Shows `repo`'s pull requests. Another repository than the open Project's opens in the Project it belongs to, else
   * under No project, and the window switches there first (UI-19).
   */
  async function chooseRepository(repo: RepoRef): Promise<void> {
    const recent = withRecent(saved.value.recent, repo);
    if (projectId.value !== null && sameRepo(repo, projectRepo.value)) {
      save({ recent });
      return;
    }
    const owner = projectId.value === null ? null : await projectOf(repo);
    if (projectId.value !== null) await switchProjectFirst(context(), owner, repoSlug(repo));
    if (sameRepo(repo, repository.value) && owner === null && sameRepo(repo, saved.value.repository)) return;
    save({ repository: owner === null ? repo : saved.value.repository, recent, selected: null });
  }

  /** The Project whose repository `repo` is, or null: each Project's repository comes from the core. */
  async function projectOf(repo: RepoRef): Promise<string | null> {
    const core = context().core;
    const projects = await core.projects.list().catch(() => []);
    for (const project of projects) {
      const resolved = await core.review.repositories.resolve({ projectId: project.id }).catch(() => null);
      if (resolved && sameRepo(resolved.repository, repo)) return project.id;
    }
    return null;
  }

  function setFilter(next: PullFilter): void {
    if (next === filter.value) return;
    save({ filter: next });
    void loadPulls();
  }

  async function resolveProject(): Promise<void> {
    const id = projectId.value;
    if (id === null) {
      projectRepo.value = null;
      return;
    }
    try {
      const resolved = await context().core.review.repositories.resolve({ projectId: id });
      if (projectId.value === id) projectRepo.value = resolved.repository;
    } catch {
      // A Project with neither review.repository nor a git remote (NOT_FOUND): nothing to follow.
      if (projectId.value === id) projectRepo.value = null;
    }
  }

  /** Lists, the open pull request and its session, current again. */
  async function refresh(): Promise<void> {
    await loadAccounts();
    await loadPulls();
    if (sessions().detail) await sessions().refresh();
    else if (selected.value !== null && repository.value !== null) await sessions().open(selected.value);
  }

  /** A refresh nobody asked for (the timer, focus): a failure leaves things as they were. */
  const refreshQuietly = (): Promise<void> => refresh().catch(() => undefined);

  /**
   * `review.testPullRequest { pr }` (§3.9): a pull request's URL, `owner/name#n`, or a number with the envelope's
   * Project (else the repository on screen). Opens its panel; it starts no session and no run.
   */
  /** A designer's link (`review.testPullRequest`'s `target: 'image'`) asked for the image first. */
  const preferImage = shallowRef(false);

  async function testPullRequest(args: HandoffArgs<{ pr: string; target?: 'image' }>): Promise<void> {
    const c = context();
    // 2.74.0 (review Phase 3 plan §3.5): a designer's link offers Run image first; it still starts nothing.
    preferImage.value = args.payload.target === 'image';
    const parsed = parsePullText(args.payload.pr);
    if (parsed === null) throw suiteError('INVALID_INPUT', c.i18n.t('review.error.notAPullRequest'));
    const repo =
      parsed.repository ??
      (args.projectId === undefined
        ? repository.value
        : (await c.core.review.repositories.resolve({ projectId: args.projectId })).repository);
    if (repo === null) throw suiteError('INVALID_INPUT', c.i18n.t('review.error.noRepository'));
    await c.commands.execute('app.switchApplet', { appletId: APPLET });
    await openPullRequest(repo, parsed.number);
  }

  /** Shows `repo`'s pull requests with pull request `number` open: its panel, no session and no run. */
  async function openPullRequest(repo: RepoRef, number: number): Promise<void> {
    await chooseRepository(repo);
    await loadPulls();
    await sessions().open(number);
  }

  /**
   * Restores the saved part, follows the window's Project, accounts and sessions, and polls while the applet is on
   * screen. Returns the function that stops.
   */
  function listen(ctx: FeatureContext): () => void {
    feature = ctx;
    saved.value = parseSaved(workspace.applets[APPLET]?.data);
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let sessionTimer: ReturnType<typeof setTimeout> | null = null;
    const onScreen = computed(() => workspace.activeApplet === APPLET);
    const onFocus = (): void => {
      if (onScreen.value) void refreshQuietly();
    };
    window.addEventListener('focus', onFocus);
    void loadAccounts().catch(() => undefined);
    const offs = [
      watch(projectId, () => void resolveProject(), { immediate: true }),
      watch(
        () => (repository.value ? repoKey(repository.value) : null),
        (key, previous) => {
          if (previous !== undefined) sessions().clear();
          if (onScreen.value && key !== null) void refreshQuietly();
          else void loadPulls();
        },
      ),
      watch(onScreen, (shown) => shown && void refreshQuietly(), { immediate: true }),
      watch(
        [onScreen, () => settings.settings['review.refreshMinutes']],
        ([shown, minutes]) => {
          if (pollTimer) clearInterval(pollTimer);
          pollTimer =
            shown && minutes > 0 ? setInterval(() => void refreshQuietly(), minutes * 60_000) : null;
        },
        { immediate: true },
      ),
      ctx.core.on('accounts.changed', () => {
        void loadAccounts()
          .then(loadPulls)
          .catch(() => undefined);
      }),
      ctx.core.on('review.sessions.changed', ({ sessionId }) => {
        if (sessions().session?.id !== sessionId) return;
        if (sessionTimer) clearTimeout(sessionTimer);
        sessionTimer = setTimeout(() => {
          sessionTimer = null;
          void sessions()
            .reload()
            .catch(() => undefined);
          void loadPulls();
        }, SESSION_RELOAD_MS);
      }),
      () => window.removeEventListener('focus', onFocus),
    ];
    return () => {
      for (const off of offs) off();
      if (pollTimer) clearInterval(pollTimer);
      if (sessionTimer) clearTimeout(sessionTimer);
      if (feature === ctx) feature = null;
    };
  }

  return {
    context,
    fail,
    openLink,
    copy,
    hasCommand,
    runCommand,
    signIn,
    accounts,
    account,
    hostKind,
    signedIn,
    projectId,
    projectRepo,
    repository,
    recent,
    filter,
    browser,
    selected,
    select,
    rememberBrowser,
    pulls,
    allPulls,
    pullsError,
    loadingPulls,
    chooseOpen,
    loadPulls,
    chooseRepository,
    openPullRequest,
    setFilter,
    refresh,
    testPullRequest,
    preferImage,
    listen,
  };
});
