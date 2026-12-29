import {
  ApprovalRequestSchema,
  effectivePolicy,
  mergeFloors,
  PREVIEW_TTL_MS,
  PreviewRegistrationSchema,
  stricterRung,
  suiteError,
  type ApprovalContext,
  type ApprovalRequest,
  type PreviewRegistration,
  type DeployRungInfo,
  type PreviewRequiredData,
  type RiskClass,
  type Rung,
  type EffectiveSafetyPolicy,
  type EnvironmentTag,
  type SafetyFloor,
  type TeamOrigin,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { connectionLinks, projectFileAt, projectRecord, projectView } from './projects';
import type { MockState } from './state';
import { appendTimeline, invalidInput } from './timeline';

// The safety ladder in the mock (suite principles §4): the twin of the core's runtime/protection.ts. A team floor comes
// from the folder's project file; the mock's files are fixtures, so there is no last valid copy to fall back to.
// Previews live in memory per mock state, like the core's; decisions on protected Project environments go to the
// mock's timeline, as the core's recorder (timeline/approvals.ts) does.

export type PolicyContext = { projectId: string; environmentKey: string } | { tag: EnvironmentTag };

/** The environment as a prompt shows it, its effective policy, and what typed confirmation types. */
export interface ResolvedContext {
  policy: EffectiveSafetyPolicy;
  environment: { name: string; tag: EnvironmentTag };
  typed: string;
  projectId: string | null;
  key: string | null;
}

/** One environment's team floor; null without one, or for a key the file doesn't define. */
export function floorFor(
  mock: MockState,
  projectId: string,
  environmentKey: string,
): { rungs: SafetyFloor; projectName: string } | null {
  const record = mock.projectRecords.get(projectId);
  if (!record) return null;
  const file = projectFileAt(mock, record.rootPath);
  if (file.state !== 'ok' || !file.file.environments.some((e) => e.key === environmentKey)) return null;
  const rungs = file.file.safety?.[environmentKey];
  if (!rungs || Object.keys(rungs).length === 0) return null;
  return { rungs: structuredClone(rungs), projectName: record.name };
}

/** The merged floor of every Project environment a database connection is linked to. */
export function floorForConnection(
  mock: MockState,
  connectionId: string,
): { floor: SafetyFloor; from: (TeamOrigin & { rungs: SafetyFloor })[] } | null {
  const found = connectionLinks(mock, connectionId).flatMap((link) => {
    const floor = floorFor(mock, link.projectId, link.environmentKey);
    return floor ? [{ ...floor, environmentKey: link.environmentKey }] : [];
  });
  if (found.length === 0) return null;
  return {
    floor: mergeFloors(found.map((f) => f.rungs)),
    from: found.map((f) => ({
      projectName: f.projectName,
      environmentKey: f.environmentKey,
      rungs: f.rungs,
    })),
  };
}

/**
 * A database connection's policy, the twin of the core's connectionPolicy: its own environment tag under the personal
 * `safety.ladder`, tightened by floorForConnection. The team named is the linked environment whose `execute` rung is
 * the merged one, else the first with a floor. `protected` is what explain.plan asks before ANALYZE (WP 5.9).
 */
export function connectionPolicy(mock: MockState, connectionId: string): EffectiveSafetyPolicy {
  const floors = floorForConnection(mock, connectionId);
  const team = floors?.from.find((f) => f.rungs.execute === floors.floor.execute) ?? floors?.from[0];
  return effectivePolicy({
    tag: mock.connection(connectionId).environment,
    environment: null,
    personal: mock.settings['safety.ladder'],
    floor:
      floors && team
        ? { projectName: team.projectName, environmentKey: team.environmentKey, rungs: floors.floor }
        : null,
  });
}

/** safety.effectivePolicy's body, and requireApproval's view of its context. */
export function effective(mock: MockState, context: ApprovalContext | PolicyContext): ResolvedContext {
  const personal = mock.settings['safety.ladder'];
  if ('tag' in context) {
    const name = 'name' in context ? context.name : context.tag;
    return {
      policy: effectivePolicy({ tag: context.tag, environment: null, personal, floor: null }),
      environment: { name, tag: context.tag },
      typed: name,
      projectId: null,
      key: null,
    };
  }
  const { projectId, environmentKey } = context;
  const project = projectView(mock, projectRecord(mock, projectId));
  const found = project.environments.find((e) => e.key === environmentKey);
  if (!found) throw suiteError('NOT_FOUND', `Environment "${environmentKey}" not found in ${project.name}`);
  const floor = floorFor(mock, projectId, environmentKey);
  return {
    policy: effectivePolicy({
      tag: found.tag,
      environment: { projectId, key: found.key, name: found.name },
      personal,
      floor: floor && { projectName: floor.projectName, environmentKey, rungs: floor.rungs },
    }),
    environment: { name: found.name, tag: found.tag },
    typed: found.key,
    projectId,
    key: found.key,
  };
}

/** How many previews the mock keeps; the oldest go first. */
const MAX_PREVIEWS = 200;

interface StoredPreview {
  registration: PreviewRegistration;
  registeredAt: number;
}

const previewStores = new WeakMap<MockState, Map<string, StoredPreview>>();
function previewsOf(mock: MockState): Map<string, StoredPreview> {
  let previews = previewStores.get(mock);
  if (!previews) {
    previews = new Map();
    previewStores.set(mock, previews);
  }
  return previews;
}

const previewKey = (p: Pick<PreviewRegistration, 'applet' | 'riskClass' | 'target'>, hash: string): string =>
  JSON.stringify([p.applet, p.riskClass, p.target, hash]);

/** Registers a preview of exactly what an action will do; valid PREVIEW_TTL_MS, approves once. */
export function registerPreview(mock: MockState, input: PreviewRegistration): { previewId: string } {
  const parsed = PreviewRegistrationSchema.safeParse(input);
  if (!parsed.success) throw invalidInput('the preview', parsed.error);
  const previews = previewsOf(mock);
  const key = previewKey(parsed.data, parsed.data.payloadHash);
  previews.delete(key);
  previews.set(key, { registration: parsed.data, registeredAt: mock.now().getTime() });
  while (previews.size > MAX_PREVIEWS) {
    const oldest = previews.keys().next().value;
    if (oldest === undefined) break;
    previews.delete(oldest);
  }
  return { previewId: `prv_${mock.id()}` };
}

/** Takes the preview for the request's hash, or throws PREVIEW_REQUIRED saying why. */
function takePreview(mock: MockState, request: ApprovalRequest): StoredPreview {
  const fail = (reason: PreviewRequiredData['reason']) =>
    suiteError('PREVIEW_REQUIRED', 'Preview this first, then approve exactly what was previewed', {
      hint: 'Any change to what runs needs a new preview.',
      data: { riskClass: request.riskClass, target: request.target, reason } satisfies PreviewRequiredData,
    });
  const hash = request.previewHash;
  if (hash === undefined) throw fail('missing');
  const previews = previewsOf(mock);
  const key = previewKey(request, hash);
  const found = previews.get(key);
  if (found) {
    previews.delete(key);
    if (mock.now().getTime() - found.registeredAt > PREVIEW_TTL_MS) throw fail('expired');
    return found;
  }
  const known = [...previews.values()].some(
    ({ registration: p }) =>
      p.payloadHash === hash ||
      (p.applet === request.applet && p.riskClass === request.riskClass && p.target === request.target),
  );
  throw fail(known ? 'mismatch' : 'missing');
}

/** The core's timelineApprovalRecorder: a protected decision with a Project becomes an approval entry. */
function recordDecision(
  mock: MockState,
  request: ApprovalRequest,
  resolved: ResolvedContext,
  decision: { approvalId: string; outcome: 'approved' | 'blocked' | 'cancelled' },
): void {
  const { policy, projectId, key } = resolved;
  if (!policy.protected || projectId === null) return;
  const source = policy.sources[request.riskClass];
  const line = request.summary.split(/\r?\n/)[0]?.trim() ?? '';
  const summary = line === '' ? `${request.riskClass}: ${request.target}` : line;
  try {
    appendTimeline(mock, {
      projectId,
      environmentKey: key,
      applet: request.applet,
      kind: 'approval',
      outcome: decision.outcome,
      summary: summary.length <= 500 ? summary : `${summary.slice(0, 499)}…`,
      targetRef: decision.approvalId,
      rung: policy.rungs[request.riskClass],
      rungSource: source,
      link: request.link ?? null,
      data: {
        riskClass: request.riskClass,
        target: request.target,
        team: source === 'team' ? policy.team : null,
      },
    });
  } catch {
    // As in the core: recording never fails the approval.
  }
}

/** The rung a server change walks for its risk class in `context` (deploy's change sets, the monitor applet's plans). */
export function rungFor(mock: MockState, context: ApprovalContext, riskClass: RiskClass): DeployRungInfo {
  const { policy } = effective(mock, context);
  const source = policy.sources[riskClass];
  return { rung: policy.rungs[riskClass], source, team: source === 'team' ? policy.team : null };
}

/** PREVIEW_REQUIRED, as every approval in the suite: the plan the user saw isn't the one that would run. */
export const stalePreview = (riskClass: RiskClass, target: string, reason: PreviewRequiredData['reason']) =>
  suiteError(
    'PREVIEW_REQUIRED',
    reason === 'missing'
      ? 'Review the changes first'
      : reason === 'expired'
        ? 'The changes are older than 15 minutes'
        : 'The changes differ from the ones you saw',
    {
      hint: 'Review the changes again, then apply them.',
      data: { riskClass, target, reason } satisfies PreviewRequiredData,
    },
  );

/**
 * The twin of the core's requireApproval: the same rungs, prompts, errors and timeline entries. `atLeast` raises the
 * rung (a deploy whose migration preview failed is typed at least, deploy applet design §3.5); the source stays.
 * `action` titles the prompt in place of the risk class, sent without it, as the core's ApprovalPrompt (hunt 7 S4).
 */
export async function requireApproval(
  mock: MockState,
  input: ApprovalRequest,
  origin: OriginPort,
  signal?: AbortSignal,
  options: { atLeast?: Rung; action?: string } = {},
): Promise<{ approvalId: string }> {
  const parsed = ApprovalRequestSchema.safeParse(input);
  if (!parsed.success) throw invalidInput('the approval request', parsed.error);
  const request = parsed.data;
  const resolved = effective(mock, request.context);
  const { policy, environment } = resolved;
  // Typed confirmation never degrades to a plain confirm: a blank name types the target instead.
  const typed = resolved.typed.trim() === '' ? request.target : resolved.typed;
  const own = policy.rungs[request.riskClass];
  const rung = options.atLeast === undefined ? own : stricterRung(own, options.atLeast);
  const source = policy.sources[request.riskClass];
  const approvalId = `apr_${mock.id()}`;
  const decide = (outcome: 'approved' | 'blocked' | 'cancelled'): void =>
    recordDecision(mock, request, resolved, { approvalId, outcome });
  if (rung === 'allow') {
    decide('approved');
    return { approvalId };
  }
  if (rung === 'block') {
    decide('blocked');
    throw suiteError(
      'READ_ONLY_VIOLATION',
      `${environment.name} doesn’t allow ${request.riskClass} actions`,
      source === 'team' && policy.team
        ? {
            hint: `The project file of ${policy.team.projectName} blocks this in ${policy.team.environmentKey}.`,
          }
        : { hint: 'Change it in Settings → Protected environments.' },
    );
  }
  const preview = rung === 'preview' || request.previewHash !== undefined ? takePreview(mock, request) : null;
  const answer = await mock.prompts
    .ask<'confirm'>(
      origin,
      {
        kind: 'confirm',
        applet: request.applet,
        action: options.action ?? request.summary.split('\n')[0] ?? request.summary,
        target: request.target,
        environment,
        ...(options.action === undefined ? { riskClass: request.riskClass } : {}),
        rung: rung === 'typed' ? 'typed' : 'confirm',
        rungSource: source,
        ...(source === 'team' && policy.team ? { team: policy.team } : {}),
        summary: request.summary,
        ...(rung === 'typed' ? { typed: { expected: typed } } : {}),
        ...(preview
          ? {
              preview: {
                summary: preview.registration.summary,
                registeredAt: new Date(preview.registeredAt).toISOString(),
              },
            }
          : {}),
      },
      signal,
    )
    .catch((error: unknown) => {
      decide('cancelled');
      throw error;
    });
  if (!answer.confirmed) {
    decide('cancelled');
    throw suiteError('PROMPT_CANCELLED', `${environment.name}: not confirmed`);
  }
  if (rung === 'typed' && answer.typedText?.trim() !== typed) {
    decide('cancelled');
    throw suiteError('PROMPT_CANCELLED', `${environment.name}: the typed name didn’t match`);
  }
  decide('approved');
  return { approvalId };
}

const PROTECTED_TAGS: ReadonlySet<EnvironmentTag> = new Set(['staging', 'production']);

/**
 * The MCP plan's §3.1.4 and the coordinator's rule (review of #430): protected when its own tag is staging or production, when
 * its effective policy is, or when it is linked to a staging or production Project environment. The tag counts on its
 * own, so lowering production's execute rung doesn't unprotect it. MCP's access and AI's (WP 5.16) both use it.
 */
export function isProtectedConnection(mock: MockState, connectionId: string): boolean {
  const config = mock.connections.get(connectionId);
  if (config && PROTECTED_TAGS.has(config.environment)) return true;
  if (connectionPolicy(mock, connectionId).protected) return true;
  return connectionLinks(mock, connectionId).some((link) => {
    const record = mock.projectRecords.get(link.projectId);
    const tag = record
      ? projectView(mock, projectRecord(mock, link.projectId)).environments.find(
          (e) => e.key === link.environmentKey,
        )?.tag
      : undefined;
    return tag !== undefined && PROTECTED_TAGS.has(tag);
  });
}
