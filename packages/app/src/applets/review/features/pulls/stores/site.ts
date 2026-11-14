import type { Site } from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef, watch } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import {
  baseBranch,
  openDatabaseArgs,
  pullBranch,
  runBaseArgs,
  runBranchArgs,
  runFromFinished,
  runFromProgress,
  runFromSite,
  siteTargetView,
  type BranchRunView,
} from '../composables/site';
import { useReviewStore } from './review';
import { useSessionStore } from './session';

// The session's branch site (review design §3.4, WP 14.7). Run locally hands the pull request to sites' Run branch
// dialog, where the user presses Run; nothing runs before that. This store then finds the branch site by its branch
// (sites.branches.get), fills its id into the session's target, and follows it by that id: the run through
// sites.branches.progress and .finished (sent to the window that pressed Run), the site through the broadcast
// sites.state and sites.changed. Review Phase 3 plan §3.6: Compare with base runs the base branch the same way, as
// `pr-<n>-base`, and this store follows that site too.

/** sites registers it with its Run branch dialog (its Phase 2 UI); until then the target bar offers only a URL. */
const RUN_BRANCH = 'sites.runBranch';
/** The target bar's Reset database… and Open database (Phase 2 plan §3.4 item 4), each shown while it exists. */
const RESET_DATABASE = 'sites.resetBranchDatabase';
const OPEN_DATABASE = 'database.openConnection';

export const useBranchSiteStore = defineStore('review.site', () => {
  const review = useReviewStore();
  const sessions = useSessionStore();

  const site = shallowRef<Site | null>(null);
  const run = shallowRef<BranchRunView | null>(null);
  /** §3.6: the base branch's site, when it has run. */
  const base = shallowRef<Site | null>(null);
  let request = 0;
  let baseRequest = 0;

  const target = computed(() => {
    const shown = sessions.session?.target;
    return shown?.kind === 'site' ? shown : null;
  });

  /** The Project the pull request runs in: the session's own, else the window's when it is the repository's. */
  const project = computed(() => {
    const session = sessions.session;
    if (!session) return null;
    if (session.projectId !== null)
      return { projectId: session.projectId, environmentKey: session.environmentKey };
    const { projectId, environmentKey } = sessions.projectFields(session.repository);
    return projectId === undefined ? null : { projectId, environmentKey: environmentKey ?? null };
  });

  const view = computed(() => siteTargetView(site.value, run.value));
  const baseView = computed(() => siteTargetView(base.value, null));

  /** Whether Run locally can be offered at all: sites is there with its Run branch dialog. */
  const available = (): boolean => review.hasCommand(RUN_BRANCH);
  /** Whether it can run now: sites runs branches of a Project, so the repository needs one. */
  const canRun = (): boolean => available() && project.value !== null;

  /** Run locally: sites' Run branch dialog with the pull request's plan, then the session tests on its branch site. */
  async function runLocally(): Promise<void> {
    const pull = sessions.detail;
    const where = project.value;
    if (!pull || !where || !sessions.session) return;
    const branch = pullBranch(pull.number);
    try {
      await review
        .context()
        .commands.execute(
          RUN_BRANCH,
          runBranchArgs(pull, sessions.session.testedSha, where, review.hostKind),
        );
    } catch (error) {
      review.fail('review.error.runLocally', error);
      return;
    }
    if (target.value?.branch !== branch) await sessions.setTarget({ kind: 'site', branch, siteId: null });
  }

  /** Finds the branch site by its branch and keeps the session's target's site id in step with it. */
  async function resolve(): Promise<void> {
    const mine = ++request;
    const session = sessions.session;
    const wanted = target.value;
    const where = project.value;
    if (!session || !wanted || !where) {
      site.value = null;
      run.value = null;
      return;
    }
    let found: Site | null;
    try {
      found = await review
        .context()
        .core.sites.branches.get({ projectId: where.projectId, branch: wanted.branch });
    } catch {
      // Without sites' run branch in the core, or with the Project gone, there is nothing to follow; the target keeps
      // the site id it had.
      if (mine === request) site.value = null;
      return;
    }
    if (mine !== request) return;
    site.value = found;
    run.value = runFromSite(found, run.value);
    const siteId = found?.id ?? null;
    if (siteId !== wanted.siteId && session.state !== 'superseded')
      await sessions.setTarget({ ...wanted, siteId });
  }

  /** §3.6: sites' Run branch dialog with the base branch's plan; the user presses Run. */
  async function runBase(): Promise<void> {
    const pull = sessions.detail;
    const where = project.value;
    if (!pull || !where) return;
    try {
      await review.context().commands.execute(RUN_BRANCH, runBaseArgs(pull, where));
    } catch (error) {
      review.fail('review.error.runBase', error);
    }
  }

  /** Finds the base branch's site, once it has run. */
  async function resolveBase(): Promise<void> {
    const mine = ++baseRequest;
    const session = sessions.session;
    const where = project.value;
    if (!session || !target.value || !where) {
      base.value = null;
      return;
    }
    try {
      const found = await review
        .context()
        .core.sites.branches.get({ projectId: where.projectId, branch: baseBranch(session.number) });
      if (mine === baseRequest) base.value = found;
    } catch {
      if (mine === baseRequest) base.value = null;
    }
  }

  /** Opens the branch site in sites, where its log is. */
  function openInSites(): void {
    const id = site.value?.id;
    if (id) review.runCommand('sites.openSite', { targetId: id, payload: {} });
  }

  /** Without a Project for the repository, Run locally offers to open one. */
  const openProject = (): void => review.runCommand('projects.open');

  /** Reset database…: sites' dialog with the reset's plan, which asks before anything is dropped. */
  const canReset = (): boolean => (site.value?.branch ?? null) !== null && review.hasCommand(RESET_DATABASE);
  function resetDatabase(): void {
    const id = site.value?.id;
    if (id) review.runCommand(RESET_DATABASE, { payload: { siteId: id } });
  }

  /** Open database: the branch site's database in {applet.database}, by name. */
  const databaseArgs = computed(() => (site.value ? openDatabaseArgs(site.value) : null));
  const canOpenDatabase = (): boolean => databaseArgs.value !== null && review.hasCommand(OPEN_DATABASE);
  function openDatabase(): void {
    const args = databaseArgs.value;
    if (args) review.runCommand(OPEN_DATABASE, args);
  }

  /** Follows the session's branch site while the feature is set up. Returns the function that stops. */
  function listen(ctx: FeatureContext): () => void {
    /** Events name the site by its id: the one found, else the one the session's target recorded. */
    const ours = (siteId: string): boolean => siteId === (site.value?.id ?? target.value?.siteId ?? null);
    const isBase = (siteId: string): boolean => siteId === base.value?.id;
    const key = computed(() => {
      const session = sessions.session;
      const wanted = target.value;
      return session && wanted ? `${session.id}\n${wanted.branch}\n${project.value?.projectId ?? ''}` : null;
    });
    const offs = [
      watch(
        key,
        (next, previous) => {
          if (next !== previous) {
            site.value = null;
            run.value = null;
            base.value = null;
          }
          void resolve();
          void resolveBase();
        },
        { immediate: true },
      ),
      ctx.core.on('sites.changed', ({ siteId, reason }) => {
        // A run records its site before its first step: until the session's is found, a new one may be it.
        if (target.value && (ours(siteId) || (reason === 'created' && site.value === null))) void resolve();
        if (target.value && (isBase(siteId) || (reason === 'created' && base.value === null)))
          void resolveBase();
      }),
      ctx.core.on('sites.state', ({ siteId, runtime }) => {
        const shownBase = base.value;
        if (shownBase?.id === siteId) {
          base.value = { ...shownBase, runtime };
          if (shownBase.runtime.state !== runtime.state) void resolveBase();
        }
        const shown = site.value;
        if (!shown || shown.id !== siteId) return;
        site.value = { ...shown, runtime };
        // Its URL comes and goes with its web process.
        if (shown.runtime.state !== runtime.state) void resolve();
      }),
      ctx.core.on('sites.branches.progress', (event) => {
        if (ours(event.siteId)) run.value = runFromProgress(event);
      }),
      ctx.core.on('sites.branches.finished', (event) => {
        if (isBase(event.siteId)) void resolveBase();
        if (!ours(event.siteId)) return;
        run.value = runFromFinished(event, run.value);
        void resolve();
        // The pull request again: a push since the session started shows as the head-moved banner, not as a served
        // commit that differs.
        if (event.outcome === 'ok') void sessions.refresh().catch(() => undefined);
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }

  return {
    site,
    run,
    base,
    baseView,
    runBase,
    target,
    project,
    view,
    available,
    canRun,
    runLocally,
    openInSites,
    openProject,
    canReset,
    resetDatabase,
    canOpenDatabase,
    openDatabase,
    listen,
  };
});
