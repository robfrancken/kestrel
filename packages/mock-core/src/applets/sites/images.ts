import {
  IMAGE_STEPS,
  SITE_IMAGE_PORT_DEFAULT,
  suiteError,
  type ImagePlan,
  type ImagePlanRequest,
  type ImageStep,
  type PreviewRequiredData,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { sha256Hex } from '#mock-core/runtime/hash';
import { effective, requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { IMAGE_RUN_LOG } from './fixtures';
import { appendLog } from './logs';
import {
  approvalContextOf,
  broadcastChanged,
  mainSiteOf,
  sitesOf,
  uniqueSlug,
  type SiteRecord,
} from './store';

// Image sites in the mock (2.73.0; review Phase 3 plan §3.5): a plan names the digest, the runtime, the port and the
// env that goes in; apply asks at `execute`, at least `confirm`, records the site with its image and plays pull, start
// and health as sites.images.progress, then sites.images.finished. The same pull request's image site moves to the new
// digest (`replaces`). A reference whose path ends in `fail-<step>` fails at that step.

interface ImageRun {
  runId: string;
  siteId: string;
  origin: OriginPort;
  timers: Set<ReturnType<typeof setTimeout>>;
}

const state = new WeakMap<MockState, { plans: Map<string, ImagePlanRequest>; runs: Map<string, ImageRun> }>();
function imagesOf(mock: MockState) {
  let found = state.get(mock);
  if (!found) state.set(mock, (found = { plans: new Map(), runs: new Map() }));
  return found;
}

/** The image site of the same image, for Run again, which names no pull request. */
const sameImage = (mock: MockState, request: ImagePlanRequest): SiteRecord | undefined =>
  [...sitesOf(mock).records.values()].find(
    (record) =>
      record.projectId === request.projectId &&
      record.image?.reference === request.reference &&
      record.image.digest === request.digest,
  );

const slugFor = (mock: MockState, request: ImagePlanRequest): string =>
  request.pullRequest
    ? `pr-${request.pullRequest.number}-image`
    : (sameImage(mock, request)?.name ?? `image-${request.digest.slice(7, 19)}`);

/** The image site of the same pull request (or digest), if one exists. */
const existing = (mock: MockState, request: ImagePlanRequest): SiteRecord | undefined =>
  [...sitesOf(mock).records.values()].find(
    (record) =>
      record.projectId === request.projectId && record.name === slugFor(mock, request) && record.image,
  );

async function build(mock: MockState, request: ImagePlanRequest): Promise<ImagePlan> {
  const main = mainSiteOf(mock, request.projectId);
  if (!main) throw suiteError('NOT_FOUND', 'That Project has no site to run its image beside');
  const slug = slugFor(mock, request);
  const before = existing(mock, request)?.image ?? null;
  const context = approvalContextOf({ ...main, name: slug });
  const rung = effective(mock, context).policy.rungs.execute;
  const plan: Omit<ImagePlan, 'planId'> = {
    site: {
      name: slug,
      slug,
      url: `http://${slug}.${main.slug}.localhost:${mock.settings['sites.routerPort']}`,
    },
    reference: request.reference,
    digest: request.digest,
    registry: request.reference.split('/')[0]!,
    runtime: 'docker',
    containerPort: SITE_IMAGE_PORT_DEFAULT,
    env: [{ key: 'APP_ENV', value: 'preview' }],
    healthPath: null,
    pullRequest: request.pullRequest ?? null,
    replaces: before !== null && before.digest !== request.digest ? { digest: before.digest } : null,
    // Untrusted: every run asks, at least to confirm.
    approval: { riskClass: 'execute', rung: rung === 'allow' ? 'confirm' : rung, typedText: null },
    warnings: [
      'secretsWithheld',
      ...(before !== null && before.digest !== request.digest ? (['replacesDigest'] as const) : []),
      'noHealthPath',
    ],
  };
  return { planId: await sha256Hex(JSON.stringify(plan)), ...plan };
}

export async function planImage(mock: MockState, request: ImagePlanRequest): Promise<ImagePlan> {
  const plan = await build(mock, request);
  imagesOf(mock).plans.set(plan.planId, request);
  return plan;
}

const previewRequired = (reason: PreviewRequiredData['reason']): Error =>
  suiteError('PREVIEW_REQUIRED', 'The plan changed: plan the image run again', { data: { reason } });

export async function applyImage(
  mock: MockState,
  params: { planId: string },
  origin: OriginPort,
  signal: AbortSignal,
): Promise<{ runId: string; siteId: string }> {
  const request = imagesOf(mock).plans.get(params.planId);
  if (!request) throw previewRequired('missing');
  const plan = await build(mock, request);
  if (plan.planId !== params.planId) throw previewRequired('mismatch');
  const main = mainSiteOf(mock, request.projectId)!;
  await requireApproval(
    mock,
    {
      applet: 'sites',
      riskClass: 'execute',
      target: plan.site.name,
      context: approvalContextOf({ ...main, name: plan.site.name }),
      summary: `Run image ${plan.reference}@${plan.digest.slice(0, 19)}… as ${plan.site.name}`,
    },
    origin,
    signal,
    { atLeast: 'confirm' },
  );
  imagesOf(mock).plans.delete(params.planId);
  const image = {
    reference: plan.reference,
    digest: plan.digest,
    pulledAt: null,
    pullRequest: request.pullRequest?.number ?? null,
  };
  let record = existing(mock, request);
  const created = record === undefined;
  // Run again names no pull request: the site keeps its own. Its old container goes first.
  if (record) {
    record.image = { ...image, pullRequest: image.pullRequest ?? record.image?.pullRequest ?? null };
    record.imageRunning = false;
  } else {
    const id = mock.id();
    record = {
      id,
      name: plan.site.name,
      slug: uniqueSlug(mock, `${plan.site.slug}-${main.slug}`),
      rootPath: main.rootPath,
      projectId: request.projectId,
      environmentKey: main.environmentKey,
      phpSetting: '',
      processes: {},
      branch: null,
      image,
    };
    sitesOf(mock).records.set(id, record);
  }
  broadcastChanged(mock, record.id, created ? 'created' : 'updated');
  const run: ImageRun = { runId: mock.runtimeId('image'), siteId: record.id, origin, timers: new Set() };
  imagesOf(mock).runs.set(run.runId, run);
  play(mock, run, /\/fail-([a-z]+)$/.exec(plan.reference)?.[1] ?? null, 0);
  return { runId: run.runId, siteId: run.siteId };
}

function play(mock: MockState, run: ImageRun, failing: string | null, at: number): void {
  const step: ImageStep | undefined = IMAGE_STEPS[at];
  const ids = { runId: run.runId, siteId: run.siteId };
  const progress = (state: 'running' | 'done' | 'failed', detail?: string) =>
    step !== undefined &&
    mock.events.toOrigin(run.origin, 'sites.images.progress', {
      ...ids,
      step,
      state,
      ...(detail === undefined ? {} : { detail }),
    });
  const finished = (outcome: 'ok' | 'failed') => {
    imagesOf(mock).runs.delete(run.runId);
    mock.events.toOrigin(run.origin, 'sites.images.finished', {
      ...ids,
      outcome,
      ...(outcome === 'failed' && step !== undefined ? { step } : {}),
    });
  };
  if (step === undefined) {
    const record = sitesOf(mock).records.get(run.siteId);
    if (record) record.imageRunning = true;
    broadcastChanged(mock, run.siteId, 'updated');
    return finished('ok');
  }
  progress('running');
  const timer = setTimeout(() => {
    run.timers.delete(timer);
    if (step === failing) {
      progress('failed', `The ${step} step failed in the mock`);
      return finished('failed');
    }
    if (step === 'pull') {
      const record = sitesOf(mock).records.get(run.siteId);
      if (record?.image) record.image.pulledAt = mock.iso();
    }
    appendLog(mock, run.siteId, IMAGE_RUN_LOG, [`— ${step} —`, `${step} done`]);
    progress('done');
    play(mock, run, failing, at + 1);
  }, 20);
  run.timers.add(timer);
}

export function cancelImage(mock: MockState, runId: string, origin: OriginPort): void {
  const run = imagesOf(mock).runs.get(runId);
  if (!run || run.origin.id !== origin.id) throw suiteError('NOT_FOUND', 'No such image run');
  for (const timer of run.timers) clearTimeout(timer);
  imagesOf(mock).runs.delete(runId);
  mock.events.toOrigin(run.origin, 'sites.images.finished', {
    runId,
    siteId: run.siteId,
    outcome: 'cancelled',
  });
}
