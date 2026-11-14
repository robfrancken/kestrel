import { createHash, randomUUID } from 'node:crypto';

import {
  IMAGE_STEPS,
  PREVIEW_TTL_MS,
  SITE_IMAGE_PORT_DEFAULT,
  suiteError,
  type ApprovalContext,
  type ContainerTool,
  type EgressPurpose,
  type ImagePlan,
  type ImagePlanRequest,
  type ImageStep,
  type ImageWarning,
  type PreviewRequiredData,
  type Rung,
  type SiteImage,
} from '@suite/contracts';

import type { RunCommand } from '#core/containers/runtime';
import type { OriginPort } from '#core/services';
import type { AppStore, SiteImageRecord, SiteRecord } from '#core/store/types';
import { canonical } from '../branches/job';
import { branchHost } from '../branches/names';
import { uniqueSlug } from '../records';
import { sitesError } from '../view';
import { containerName, pullArgs, removeArgs, runArgs } from './container';

// Image sites (2.73.0; review Phase 3 plan §3.5, WP 13.24): a pull request's image, which the team's CI built, run as
// an untrusted site beside the Project's main site. The plan reads only: the runtime, the project file's `sites.image`
// (port, non-secret env, health path) and the image site it would replace. Apply rebuilds it (PREVIEW_REQUIRED when it
// changed or expired), asks at `execute`, at least `confirm`, records the site, then runs pull (by digest, with the
// registry's host noted in the Network ledger), start (the old container goes first) and health, each as
// sites.images.progress, then sites.images.finished. `remove` takes the container and its volumes away. No secret goes
// in: only APP_ENV and the project file's non-secret env.

const MAX_PLANS = 64;
const PULL_TIMEOUT_MS = 15 * 60_000;
const COMMAND_TIMEOUT_MS = 60_000;
const HEALTH_TIMEOUT_MS = 120_000;
const HEALTH_EVERY_MS = 1_000;
const DETAIL_MAX = 1_000;
/** The run's APP_ENV: not production, so an image built for one doesn't act as it. */
const APP_ENV = 'preview';

export interface ImageSection {
  port?: number;
  env?: Record<string, string>;
  healthPath?: string;
}

export interface ImageDeps {
  store: Pick<AppStore, 'sites'>;
  /** The container runtime, ready; refuses (containerRuntimeNotFound or containerRuntimeDown) otherwise. */
  runtime(): Promise<{ tool: ContainerTool; binary: string; env: NodeJS.ProcessEnv }>;
  run: RunCommand;
  /** The project file's `sites.image`, or undefined. */
  section(projectId: string): Promise<ImageSection | undefined>;
  /** The Project's main site, which the image site's host goes under. */
  mainSite(projectId: string): SiteRecord | null;
  url(host: string): string;
  context(site: SiteRecord): ApprovalContext;
  rung(context: ApprovalContext): Promise<Rung>;
  registerPreview(preview: {
    applet: 'sites';
    riskClass: 'execute';
    target: string;
    payloadHash: string;
    summary: string;
  }): void;
  requireApproval(
    request: {
      applet: 'sites';
      riskClass: 'execute';
      target: string;
      context: ApprovalContext;
      previewHash: string;
      summary: string;
      atLeast: Rung;
    },
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<unknown>;
  toOrigin(
    origin: OriginPort,
    event: 'sites.images.progress' | 'sites.images.finished',
    payload: object,
  ): void;
  changed(siteId: string, reason: 'created' | 'updated'): void;
  egress: {
    allow(rule: { host: string; port: number; protocol: 'https'; purpose: EgressPurpose }): {
      revoke(): void;
    };
    noteUse(target: { host: string; port: number; protocol: 'https' }, purpose: EgressPurpose): void;
  };
  /** A free port on 127.0.0.1 for the container, or null. */
  freePort(): Promise<number | null>;
  /** Whether the container answers: on its port, or with a 2xx or 3xx at its health path. */
  healthy(port: number, healthPath: string | null): Promise<boolean>;
  /** The run's own log line. */
  note(siteId: string, text: string): void;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  now(): Date;
}

interface Kept {
  request: ImagePlanRequest;
  at: number;
}

interface Run {
  runId: string;
  siteId: string;
  origin: OriginPort;
  controller: AbortController;
}

const slugFor = (request: ImagePlanRequest): string =>
  request.pullRequest ? `pr-${request.pullRequest.number}-image` : `image-${request.digest.slice(7, 19)}`;

/** The registry's host and port, as the ledger notes them: the reference's first part. */
function registryOf(reference: string): { host: string; port: number } {
  const [first = ''] = reference.split('/');
  const at = first.lastIndexOf(':');
  return at === -1
    ? { host: first, port: 443 }
    : { host: first.slice(0, at), port: Number(first.slice(at + 1)) };
}

const previewRequired = (target: string, reason: PreviewRequiredData['reason']) =>
  suiteError('PREVIEW_REQUIRED', 'The image run changed since its plan: read it again', {
    data: { riskClass: 'execute', target, reason } satisfies PreviewRequiredData,
  });

/** What runtime output a step's failure says: one line, capped. */
const detailOf = (text: string): string => text.trim().split('\n').at(-1)?.slice(0, DETAIL_MAX) ?? '';

export function createImages(deps: ImageDeps) {
  const plans = new Map<string, Kept>();
  const runs = new Map<string, Run>();
  const imageSiteOf = (mainId: string, slug: string): SiteRecord | undefined =>
    deps.store.sites.list().find((site) => site.image?.mainSiteId === mainId && site.image.slug === slug);

  async function build(request: ImagePlanRequest): Promise<{ plan: ImagePlan; main: SiteRecord }> {
    const main = deps.mainSite(request.projectId);
    if (!main) throw suiteError('NOT_FOUND', 'That Project has no site to run its image beside');
    const section = (await deps.section(request.projectId)) ?? {};
    const { tool } = await deps.runtime();
    const slug = slugFor(request);
    const before = imageSiteOf(main.id, slug)?.image ?? null;
    const replaces = before !== null && before.digest !== request.digest ? { digest: before.digest } : null;
    const rung = await deps.rung(deps.context(main));
    const env = [
      { key: 'APP_ENV', value: APP_ENV },
      ...Object.entries(section.env ?? {})
        .filter(([key]) => key !== 'APP_ENV')
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => ({ key, value })),
    ];
    const warnings: ImageWarning[] = [
      'secretsWithheld',
      ...(replaces ? (['replacesDigest'] as const) : []),
      ...(section.healthPath === undefined ? (['noHealthPath'] as const) : []),
    ];
    const body: Omit<ImagePlan, 'planId'> = {
      site: { name: slug, slug, url: deps.url(branchHost(slug, main.slug)) },
      reference: request.reference,
      digest: request.digest,
      registry: request.reference.split('/')[0] ?? '',
      runtime: tool,
      containerPort: section.port ?? SITE_IMAGE_PORT_DEFAULT,
      env,
      healthPath: section.healthPath ?? null,
      pullRequest: request.pullRequest ?? null,
      replaces,
      // Untrusted, like a fork's run: every run asks, at least to confirm.
      approval: { riskClass: 'execute', rung: rung === 'allow' ? 'confirm' : rung, typedText: null },
      warnings,
    };
    const planId = createHash('sha256')
      .update(canonical({ plan: body, projectId: request.projectId }))
      .digest('hex');
    return { plan: { planId, ...body }, main };
  }

  function progress(run: Run, step: ImageStep, state: 'running' | 'done' | 'failed', detail?: string): void {
    deps.toOrigin(run.origin, 'sites.images.progress', {
      runId: run.runId,
      siteId: run.siteId,
      step,
      state,
      ...(detail === undefined ? {} : { detail }),
    });
  }

  const record = (siteId: string): SiteRecord => {
    const site = deps.store.sites.get(siteId);
    if (!site?.image) throw suiteError('NOT_FOUND', 'The image site is gone');
    return site;
  };
  const setImage = (siteId: string, patch: Partial<SiteImageRecord>): void => {
    const site = record(siteId);
    deps.store.sites.update(siteId, { image: { ...site.image!, ...patch } });
  };

  /** Runs one step of the container runtime; a failure throws with the runtime's last line. */
  async function runtimeStep(
    args: string[],
    timeoutMs: number,
    reason: 'imagePullFailed' | null,
  ): Promise<void> {
    const { binary, env } = await deps.runtime();
    const output = await deps.run(binary, args, { timeoutMs, env });
    if (output.code !== 0)
      throw reason === null
        ? suiteError('TOOL_FAILED', detailOf(output.stderr) || `${args[0]} failed`)
        : sitesError('TOOL_FAILED', detailOf(output.stderr) || 'The image could not be pulled', reason);
  }

  const steps: Record<ImageStep, (run: Run, plan: ImagePlan, signal: AbortSignal) => Promise<void>> = {
    async pull(run, plan) {
      const registry = registryOf(plan.reference);
      const target = { ...registry, protocol: 'https' as const };
      const purpose: EgressPurpose = {
        applet: 'sites',
        reason: 'imagePull',
        source: { kind: 'site', id: run.siteId },
      };
      // The runtime opens its own sockets: the ledger notes the registry, as a fetch's remote is.
      const rule = deps.egress.allow({ ...target, purpose });
      try {
        deps.egress.noteUse(target, purpose);
        deps.note(run.siteId, `— pull ${plan.reference}@${plan.digest} —`);
        await runtimeStep(pullArgs(plan), PULL_TIMEOUT_MS, 'imagePullFailed');
      } finally {
        rule.revoke();
      }
      setImage(run.siteId, { pulledAt: deps.now().toISOString() });
    },
    async start(run, plan) {
      const site = record(run.siteId);
      // The site's earlier container goes first, with its volumes: the image's database starts again.
      await runtimeStep(removeArgs(site.image!.container), COMMAND_TIMEOUT_MS, null).catch(() => undefined);
      const hostPort = await deps.freePort();
      if (hostPort === null) throw suiteError('TOOL_FAILED', 'No free port on 127.0.0.1 for the container');
      const name = containerName(run.siteId);
      deps.note(run.siteId, `— run ${name} on 127.0.0.1:${hostPort} —`);
      await runtimeStep(
        runArgs({ ...plan, name, siteId: run.siteId, hostPort, containerPort: plan.containerPort }),
        COMMAND_TIMEOUT_MS,
        null,
      );
      setImage(run.siteId, { container: name, hostPort });
      deps.changed(run.siteId, 'updated');
    },
    async health(run, plan, signal) {
      const { hostPort } = record(run.siteId).image!;
      const until = deps.now().getTime() + HEALTH_TIMEOUT_MS;
      while (!(await deps.healthy(hostPort, plan.healthPath))) {
        if (deps.now().getTime() > until)
          throw sitesError(
            'TOOL_FAILED',
            `The container didn't answer on ${plan.healthPath ?? `port ${plan.containerPort}`} in time`,
            'imageUnhealthy',
          );
        await deps.sleep(HEALTH_EVERY_MS, signal);
      }
    },
  };

  async function play(run: Run, plan: ImagePlan): Promise<void> {
    const signal = run.controller.signal;
    let at: ImageStep | undefined;
    try {
      for (const step of IMAGE_STEPS) {
        at = step;
        if (signal.aborted) throw suiteError('CANCELLED', 'Cancelled');
        progress(run, step, 'running');
        await steps[step](run, plan, signal);
        progress(run, step, 'done');
      }
      finish(run, 'ok');
    } catch (error) {
      const cancelled = signal.aborted;
      if (at !== undefined)
        progress(
          run,
          at,
          'failed',
          cancelled ? 'Cancelled' : detailOf(error instanceof Error ? error.message : ''),
        );
      finish(run, cancelled ? 'cancelled' : 'failed', at);
    }
  }

  function finish(run: Run, outcome: 'ok' | 'failed' | 'cancelled', step?: ImageStep): void {
    runs.delete(run.runId);
    deps.toOrigin(run.origin, 'sites.images.finished', {
      runId: run.runId,
      siteId: run.siteId,
      outcome,
      ...(outcome === 'ok' || step === undefined ? {} : { step }),
    });
    deps.changed(run.siteId, 'updated');
  }

  return {
    async plan(request: ImagePlanRequest): Promise<ImagePlan> {
      const { plan } = await build(request);
      const at = deps.now().getTime();
      for (const [id, kept] of plans) if (at - kept.at > PREVIEW_TTL_MS) plans.delete(id);
      while (plans.size >= MAX_PLANS) plans.delete(plans.keys().next().value as string);
      plans.set(plan.planId, { request, at });
      return plan;
    },

    async apply(
      planId: string,
      origin: OriginPort,
      signal: AbortSignal,
    ): Promise<{ runId: string; siteId: string }> {
      const kept = plans.get(planId);
      if (!kept) throw previewRequired(planId, 'missing');
      if (deps.now().getTime() - kept.at > PREVIEW_TTL_MS) {
        plans.delete(planId);
        throw previewRequired(planId, 'expired');
      }
      const { plan, main } = await build(kept.request);
      if (plan.planId !== planId) throw previewRequired(plan.site.name, 'mismatch');
      const summary = `Run image ${plan.reference}@${plan.digest.slice(0, 19)}… as ${plan.site.name}`;
      const context = deps.context(main);
      deps.registerPreview({
        applet: 'sites',
        riskClass: 'execute',
        target: plan.site.name,
        payloadHash: planId,
        summary,
      });
      await deps.requireApproval(
        {
          applet: 'sites',
          riskClass: 'execute',
          target: plan.site.name,
          context,
          previewHash: planId,
          summary,
          atLeast: 'confirm',
        },
        origin,
        signal,
      );
      plans.delete(planId);
      const image: SiteImage = {
        reference: plan.reference,
        digest: plan.digest,
        pulledAt: null,
        pullRequest: plan.pullRequest?.number ?? null,
      };
      const existing = imageSiteOf(main.id, plan.site.slug);
      if (existing && [...runs.values()].some((run) => run.siteId === existing.id))
        throw suiteError(
          'INVALID_INPUT',
          `${plan.site.name} is running its image already: wait for it, or cancel it`,
        );
      const site = existing
        ? deps.store.sites.update(existing.id, { image: { ...existing.image!, ...image } })
        : deps.store.sites.insert({
            name: plan.site.name,
            slug: uniqueSlug(`${plan.site.slug}-${main.slug}`, deps.store.sites.list()),
            rootPath: main.rootPath,
            projectId: main.projectId,
            environmentKey: main.environmentKey,
            phpSetting: '',
            processes: {},
            branch: null,
            image: {
              ...image,
              slug: plan.site.slug,
              mainSiteId: main.id,
              container: containerName('pending'),
              hostPort: 0,
            },
          });
      if (!existing) setImage(site.id, { container: containerName(site.id) });
      deps.changed(site.id, existing ? 'updated' : 'created');
      const run: Run = {
        runId: `imagerun_${randomUUID()}`,
        siteId: site.id,
        origin,
        controller: new AbortController(),
      };
      runs.set(run.runId, run);
      void play(run, plan);
      return { runId: run.runId, siteId: site.id };
    },

    cancel(runId: string, origin: OriginPort): void {
      const run = runs.get(runId);
      if (!run || run.origin.id !== origin.id) throw suiteError('NOT_FOUND', 'No such image run');
      run.controller.abort();
    },

    /** Takes an image site's container and its volumes away, before its record goes. */
    async remove(site: SiteRecord): Promise<void> {
      if (!site.image) return;
      for (const run of runs.values()) if (run.siteId === site.id) run.controller.abort();
      // A container that never started (or is gone already) is no reason to keep the site.
      await runtimeStep(removeArgs(site.image.container), COMMAND_TIMEOUT_MS, null).catch(
        (error: unknown) => {
          if (!(error instanceof Error && /no such container/i.test(error.message))) throw error;
        },
      );
    },

    /** The container's port on 127.0.0.1, once started: what the router and the site's URL use. */
    portOf(site: SiteRecord): number | null {
      return site.image && site.image.hostPort > 0 ? site.image.hostPort : null;
    },

    /** Aborts every run: the core is closing, or a window that applied one went. */
    abortAll(originId?: string): void {
      for (const run of runs.values())
        if (originId === undefined || run.origin.id === originId) run.controller.abort();
    },
  };
}

export type ImagesService = ReturnType<typeof createImages>;
