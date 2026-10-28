import { randomUUID } from 'node:crypto';

import {
  isSuiteError,
  PREVIEW_TTL_MS,
  suiteError,
  type BranchPlan,
  type BranchPlanRequest,
  type BranchRefs,
  type BranchRunOutcome,
  type PreviewRequiredData,
  type Site,
  type SiteBranchRun,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { recipeHash } from '../recipe/approval';
import { ensureProgramApproved } from '#core/programs/approve';
import { runtimeInternals } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import type { CoreServices } from '#core/services';
import { uniqueSlug } from '../records';
import { sitesService } from '../service';
import { adoptWorktree, listWorktrees, type ListedWorktree } from './adopt';
import { branchDeps } from './deps';
import type { BranchJob } from './job';
import { buildPlan } from './plan';
import { branchRefs } from './refs';
import { branchReports, VERB } from './report';
import { runSteps } from './runner';
import type { PlanIds } from './snapshots';
import { jobSteps } from './steps';

// Local sites design §9 (SITES-8, SITES-9): sites.branches.*. A plan is kept by its id for apply, which builds it
// again, refuses one that changed (PREVIEW_REQUIRED), registers it as the preview, asks the ladder, asks main's box for
// the recipe's own commands (D8; for someone else's code, at each commit it pins), and starts the run. A run belongs to the window that applied it: only that window
// may cancel it, its progress goes there, and it is cancelled when that window closes; its site's `branch.run` says
// where it is for everyone else (`review`).

export interface BranchesService {
  /** From `origin`: the snapshot engine's reads (WP 13.19d) may ask it for a sign-in. */
  plan(request: BranchPlanRequest, origin: OriginPort, signal: AbortSignal): Promise<BranchPlan>;
  apply(
    planId: string,
    typed: string | undefined,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<{ runId: string; siteId: string }>;
  cancel(runId: string, origin: OriginPort): void;
  get(projectId: string, branch: string): Promise<Site | null>;
  /** The Run branch dialog's suggestions: reads refs only. */
  refs(projectId: string): Promise<BranchRefs>;
  /** Phase 3 (plan §3.6): the Project's worktrees, as git lists them now, without the main checkout. */
  worktrees(projectId: string): Promise<ListedWorktree[]>;
  /** A branch site for a worktree made elsewhere: the user's, never deleted or dropped by {brand}. */
  adopt(projectId: string, path: string): Promise<Site>;
}

interface Run {
  runId: string;
  siteId: string;
  origin: OriginPort;
  controller: AbortController;
  job: BranchJob;
  plan: BranchPlan;
  /** The step it is at. */
  step: string;
}

/** Plans kept for apply; the oldest go first past this many. */
const MAX_PLANS = 64;
const RUN_STATE: Readonly<Record<BranchRunOutcome, SiteBranchRun['state']>> = {
  ok: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
};

const previewRequired = (
  riskClass: BranchJob['riskClass'],
  target: string,
  reason: PreviewRequiredData['reason'],
) =>
  suiteError('PREVIEW_REQUIRED', 'The plan changed. Review it again before running it.', {
    data: { riskClass, target, reason } satisfies PreviewRequiredData,
  });

const errorCode = (error: unknown) => (isSuiteError(error) ? error.code : undefined);

/** main.confirmProgram's longest name. */
const NAME_MAX = 100;

/**
 * The name main's box shows the recipe's commands under: the Project's, and for someone else's code the commit it runs,
 * which is part of the approval's key, so each new head of a fork's pull request asks again (review's RV5).
 */
function boxName(name: string, head: string | null): string {
  const commit = head === null ? '' : ` at ${head}`;
  return `${name.slice(0, NAME_MAX - commit.length)}${commit}`;
}

const services = new WeakMap<CoreServices, BranchesService>();

export function branchesService(core: CoreServices): BranchesService {
  const existing = services.get(core);
  if (existing) return existing;
  const internals = runtimeInternals(core);
  const sites = sitesService(core);
  const { store, events, logger } = core;
  const deps = branchDeps(core, sites);
  const reports = branchReports({ internals, logger });
  /** Each plan's request, and the ids its snapshot engine actions were built with (WP 13.19d). */
  const plans = new Map<string, { request: BranchPlanRequest; ids: PlanIds; at: number }>();
  const runs = new Map<string, Run>();

  /** Saves where a run is on its site, when the site is still there. */
  function track(run: Run, step: string, state: SiteBranchRun['state']): void {
    const record = store.sites.get(run.siteId);
    if (record?.branch)
      store.sites.update(run.siteId, {
        branch: { ...record.branch, run: { runId: run.runId, step, state } },
      });
  }

  /** A create run's branch site, recorded before the first step: a run that fails keeps it for its remove plan. */
  /** A branch site's main site, unless it is its own (a branch site run without one). */
  function branchMainId(siteId: string | null): string | null {
    const mainId = siteId === null ? null : (store.sites.get(siteId)?.branch?.mainSiteId ?? null);
    return mainId === siteId ? null : mainId;
  }

  function createSite(job: BranchJob): string {
    const create = job.create!;
    if (
      store.sites
        .list()
        .some((record) => record.projectId === job.projectId && record.branch?.name === create.name)
    )
      throw suiteError('INVALID_INPUT', `${create.name} already runs as a branch site`);
    const record = store.sites.insert({
      name: create.name,
      slug: uniqueSlug(create.slug, store.sites.list()),
      rootPath: job.siteRoot,
      projectId: job.projectId,
      environmentKey: create.environmentKey,
      phpSetting: create.phpSetting,
      processes: create.viteOff ? { vite: { enabled: false, preferredPort: null } } : {},
      branch: { ...create.branch, mainSiteId: create.mainSiteId ?? '', run: null },
    });
    // Without a main site the branch site is its own: `review` reads mainSiteId as a site id.
    if (create.mainSiteId === null)
      store.sites.update(record.id, { branch: { ...record.branch!, mainSiteId: record.id } });
    return record.id;
  }

  function finish(run: Run, outcome: BranchRunOutcome, step: string | undefined): void {
    // A run the core's close cancelled was recorded then; the store is gone now.
    if (!runs.delete(run.runId)) return;
    const last = step ?? run.plan.steps.at(-1)?.id ?? 'start';
    track(run, last, RUN_STATE[outcome]);
    if (store.sites.get(run.siteId)) sites.changed(run.siteId, 'updated');
    events.toOrigin(run.origin, 'sites.branches.finished', {
      runId: run.runId,
      siteId: run.siteId,
      outcome,
      ...(outcome === 'ok' || step === undefined ? {} : { step }),
    });
    reports.timeline(run, outcome, step ?? null);
    reports.notify(run, outcome, step);
  }

  function start(run: Run): void {
    const steps = jobSteps(run.job, run.siteId, deps.steps(run.origin));
    track(run, run.step, 'running');
    sites.changed(run.siteId, run.job.kind === 'create' ? 'created' : 'updated');
    reports.timeline(run, null, null);
    void runSteps(
      steps,
      {
        progress: (step, state, detail) =>
          events.toOrigin(run.origin, 'sites.branches.progress', {
            runId: run.runId,
            siteId: run.siteId,
            step,
            state,
            ...(detail === undefined ? {} : { detail }),
          }),
        at: (step, state) => {
          run.step = step;
          track(run, step, state);
        },
      },
      run.controller.signal,
    )
      .then((result) => finish(run, result.outcome, 'step' in result ? result.step : undefined))
      .catch((error: unknown) => {
        logger.warn('A branch run ended unexpectedly', { code: errorCode(error) });
        finish(run, 'failed', undefined);
      });
  }

  onLifecycle(core, {
    // A run belongs to the window that applied it: when that window goes, so does the run (as a cancel), so a hung
    // step can't hold the site until the core restarts.
    releaseOrigin: (origin) => {
      for (const run of runs.values()) if (run.origin.id === origin.id) run.controller.abort();
    },
    close: () => {
      for (const run of [...runs.values()]) {
        runs.delete(run.runId);
        run.controller.abort();
        try {
          track(run, run.step, 'cancelled');
        } catch (error) {
          logger.warn('Recording a cancelled branch run failed', { code: errorCode(error) });
        }
      }
    },
  });

  const service: BranchesService = {
    async plan(request, origin, signal) {
      const ids: PlanIds = new Map();
      const built = await buildPlan(request, deps.plan(origin, signal), ids);
      const { planId } = built.plan;
      plans.delete(planId);
      plans.set(planId, { request, ids, at: Date.now() });
      for (const id of [...plans.keys()].slice(0, Math.max(0, plans.size - MAX_PLANS))) plans.delete(id);
      return built.plan;
    },

    async apply(planId, typed, origin, signal) {
      const kept = plans.get(planId);
      const fresh = kept !== undefined && Date.now() - kept.at <= PREVIEW_TTL_MS;
      if (!fresh) throw previewRequired('execute', 'branch', kept ? 'expired' : 'missing');
      const { plan, job } = await buildPlan(kept.request, deps.plan(origin, signal), kept.ids);
      if (plan.planId !== planId) {
        plans.delete(planId);
        throw previewRequired(job.riskClass, plan.site.name, 'mismatch');
      }
      if (job.database !== null && job.database.engine !== 'sqlite' && job.database.connectionId === null)
        throw suiteError(
          'INVALID_INPUT',
          `Link a ${job.database.engine} connection to the environment first`,
          {
            hint: 'The branch gets its own database only through a database connection linked to its environment.',
          },
        );
      const typedText = plan.approval.typedText;
      if (typedText !== null && typed !== typedText)
        throw suiteError('CONFIRMATION_INVALID', `Type ${typedText} to confirm`);
      if (job.siteId !== null && [...runs.values()].some((run) => run.siteId === job.siteId))
        throw suiteError('INVALID_INPUT', `${plan.site.name} has a run going already`);

      const summary = `${VERB[job.kind]} ${plan.site.name}`;
      const target = plan.site.name;
      internals.protection.registerPreview({
        applet: 'sites',
        riskClass: job.riskClass,
        target,
        payloadHash: planId,
        summary,
      });
      await internals.protection.requireApproval(
        {
          applet: 'sites',
          riskClass: job.riskClass,
          target,
          context: job.context,
          previewHash: planId,
          summary,
        },
        origin,
        signal,
      );
      // D8: the recipe's own commands run only once main's box approved that exact list.
      if (job.recipeLines.length > 0) {
        const project = job.projectId === null ? null : store.projects.get(job.projectId);
        await ensureProgramApproved(
          {
            use: 'siteCommand',
            name: boxName(project?.data.name ?? plan.site.name, job.untrusted ? plan.head.sha : null),
            program: project?.rootPath ?? job.repository,
            args: job.recipeLines,
          },
          { windowId: origin.windowId, signal },
          core,
        );
        // The box listed the recipe's processes too: approving it counts for the branch site's starts (§10.1), an
        // update's restart included.
        const mainId = job.create ? job.create.mainSiteId : branchMainId(job.siteId);
        const main = mainId ? store.sites.get(mainId) : null;
        if (main && job.processLines.length > 0)
          store.programApprovals.add(
            recipeHash(job.processLines, { name: main.name, program: main.rootPath, branch: true }),
          );
      }
      plans.delete(planId);
      const siteId = job.create !== null ? createSite(job) : job.siteId!;
      const run: Run = {
        runId: `branchrun_${randomUUID()}`,
        siteId,
        origin,
        controller: new AbortController(),
        job,
        plan,
        step: plan.steps[0]?.id ?? 'start',
      };
      runs.set(run.runId, run);
      start(run);
      return { runId: run.runId, siteId };
    },

    cancel(runId, origin) {
      const run = runs.get(runId);
      if (!run || run.origin.id !== origin.id) throw suiteError('NOT_FOUND', `Branch run ${runId} not found`);
      run.controller.abort();
    },

    async get(projectId, branch) {
      if (!store.projects.get(projectId)) throw suiteError('NOT_FOUND', `Project ${projectId} not found`);
      const record = store.sites
        .list()
        .find((candidate) => candidate.projectId === projectId && candidate.branch?.name === branch);
      return record ? sites.view(record) : null;
    },
    // Without git, deps.plan() throws TOOL_NOT_FOUND (gitNotFound): rejected, as from the other methods.
    async refs(projectId) {
      return await branchRefs(projectId, deps.plan());
    },

    async worktrees(projectId) {
      const project = store.projects.get(projectId);
      if (!project) throw suiteError('NOT_FOUND', `Project ${projectId} not found`);
      return listWorktrees(project, deps.plan());
    },

    async adopt(projectId, path) {
      const project = store.projects.get(projectId);
      if (!project) throw suiteError('NOT_FOUND', `Project ${projectId} not found`);
      // It records a site only: nothing runs, so nothing is asked (starting it later asks as any start does).
      const record = await adoptWorktree(project, path, deps.plan());
      sites.changed(record.id, 'created');
      return sites.view(record);
    },
  };
  services.set(core, service);
  return service;
}
