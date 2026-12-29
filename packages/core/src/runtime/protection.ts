import { randomUUID } from 'node:crypto';

import {
  ApprovalRequestSchema,
  effectivePolicy,
  isSuiteError,
  mergeFloors,
  PREVIEW_TTL_MS,
  PreviewRegistrationSchema,
  stricterRung,
  suiteError,
  type ApprovalRequest,
  type EffectiveSafetyPolicy,
  type EnvironmentTag,
  type PreviewRegistration,
  type PreviewRequiredData,
  type Rung,
  type RungSource,
  type SafetyFloor,
  type TeamOrigin,
} from '@suite/contracts';

import type { ProjectsService } from '../projects/service';
import type { CoreServices, Logger, OriginPort } from '../services';
import { linkedTags } from '../snapshots/targets';
import type { AppStore } from '../store/types';
import { invalidInput } from '../util/invalid-input';
import { runtimeInternals } from './internals';
import type { PromptManager } from './prompts';

// The safety ladder (suite principles §4.4): every applet's core code calls requireApproval before a risky action.
// The rung for the action's risk class is the stricter of the user's `safety.ladder` and the team floor in the
// committed project file, read from the record's last valid copy so an invalid or deleted file keeps it. `preview`
// needs a preview registered in this process within PREVIEW_TTL_MS; each one approves once. Decisions on protected
// environments go to the ApprovalRecorder, which F4 plugs the Project timeline into. Logs carry approval ids,
// applets, classes, rungs and outcomes, never summaries or targets.

export interface ApprovalDecision {
  approvalId: string;
  request: ApprovalRequest;
  outcome: 'approved' | 'blocked' | 'cancelled';
  rung: Rung;
  source: RungSource;
  /** The Project environment whose floor set the rung, when the source is 'team'. */
  team: TeamOrigin | null;
  protected: boolean;
  projectId: string | null;
  environmentKey: string | null;
  actor: { kind: 'user' };
  at: string;
}

/** Where decisions go; F4 plugs the Project timeline in. Must never throw (a failing recorder only logs). */
export interface ApprovalRecorder {
  record(decision: ApprovalDecision): void;
}

export type PolicyContext = { projectId: string; environmentKey: string } | { tag: EnvironmentTag };

export interface ConnectionFloor {
  floor: SafetyFloor;
  /** Each Project environment with a floor, and its own rungs: the one that set a rung is named. */
  from: (TeamOrigin & { rungs: SafetyFloor })[];
}

/**
 * An action the ladder rates by a risk class whose name doesn't say what it is (a share is a `deploy`): its prompt is
 * titled and confirmed by `action` instead, sent without the class, which the window shows with a neutral button
 * (hunt 7 S4). The rung, the record and every check are still the class's.
 */
export interface ApprovalPrompt {
  /** The prompt's title and button: "Share shop". */
  action: string;
}

export interface Protection {
  /** Resolves when the action may go ahead; rejects PREVIEW_REQUIRED, PROMPT_CANCELLED or READ_ONLY_VIOLATION. */
  requireApproval(
    request: ApprovalRequest,
    origin: OriginPort,
    signal?: AbortSignal,
    prompt?: ApprovalPrompt,
  ): Promise<{ approvalId: string }>;
  registerPreview(preview: PreviewRegistration): { previewId: string };
  /** safety.effectivePolicy's body; a Project context reads the file fresh first. */
  effective(context: PolicyContext): Promise<EffectiveSafetyPolicy>;
  /** The merged floor of every Project environment linked to a database connection (sync, from lastGoodFile). */
  floorForConnection(connectionId: string): ConnectionFloor | null;
  /**
   * A database connection's policy: its own environment tag under the personal `safety.ladder`, tightened by
   * `floorForConnection` (the team named is the linked environment whose `execute` rung is the merged one, else the
   * first with a floor). `protected` is what WP 5.9 asks before EXPLAIN ANALYZE. Throws NOT_FOUND for an unknown
   * connection.
   */
  connectionPolicy(connectionId: string): EffectiveSafetyPolicy;
  setRecorder(recorder: ApprovalRecorder): void;
}

/** How many previews the core keeps; the oldest go first. */
const MAX_PREVIEWS = 200;

interface StoredPreview {
  registration: PreviewRegistration;
  registeredAt: number;
}

const previewKey = (p: Pick<PreviewRegistration, 'applet' | 'riskClass' | 'target'>, hash: string): string =>
  JSON.stringify([p.applet, p.riskClass, p.target, hash]);

export function createProtection(deps: {
  store: AppStore;
  prompts: PromptManager;
  projects: ProjectsService;
  logger: Logger;
  now?: () => Date;
}): Protection {
  const { store, prompts, projects, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const previews = new Map<string, StoredPreview>();
  let recorder: ApprovalRecorder = { record: () => undefined };

  /** The environment as the prompt shows it, its policy, and what typed confirmation types. */
  const resolve = async (context: ApprovalRequest['context'] | PolicyContext) => {
    const personal = store.settings.get()['safety.ladder'];
    if ('tag' in context) {
      const policy = effectivePolicy({ tag: context.tag, environment: null, personal, floor: null });
      const name = 'name' in context ? context.name : context.tag;
      return { policy, environment: { name, tag: context.tag }, typed: name, projectId: null, key: null };
    }
    const { projectId, environmentKey } = context;
    // projects.get re-reads the folder, so the record's last valid file is current.
    const project = await projects.get(projectId);
    const found = project.environments.find((e) => e.key === environmentKey);
    if (!found) throw suiteError('NOT_FOUND', `Environment "${environmentKey}" not found in ${project.name}`);
    const floor = projects.floorFor(projectId, environmentKey);
    const policy = effectivePolicy({
      tag: found.tag,
      environment: { projectId, key: found.key, name: found.name },
      personal,
      floor: floor && { projectName: floor.projectName, environmentKey, rungs: floor.rungs },
    });
    return {
      policy,
      environment: { name: found.name, tag: found.tag },
      typed: found.key,
      projectId,
      key: found.key,
    };
  };

  /** Takes the preview for this request's hash, or rejects PREVIEW_REQUIRED saying why. Spent whatever follows. */
  const takePreview = (request: ApprovalRequest): StoredPreview => {
    const fail = (reason: PreviewRequiredData['reason']) =>
      suiteError('PREVIEW_REQUIRED', 'Preview this first, then approve exactly what was previewed', {
        hint: 'Any change to what runs needs a new preview.',
        data: { riskClass: request.riskClass, target: request.target, reason } satisfies PreviewRequiredData,
      });
    const hash = request.previewHash;
    if (hash === undefined) throw fail('missing');
    const key = previewKey(request, hash);
    const found = previews.get(key);
    if (found) {
      previews.delete(key);
      if (now().getTime() - found.registeredAt > PREVIEW_TTL_MS) throw fail('expired');
      return found;
    }
    // Something else was previewed: this payload under another action, or another payload for this one.
    const known = [...previews.values()].some(
      ({ registration: p }) =>
        p.payloadHash === hash ||
        (p.applet === request.applet && p.riskClass === request.riskClass && p.target === request.target),
    );
    throw fail(known ? 'mismatch' : 'missing');
  };

  const floorForConnection = (connectionId: string): ConnectionFloor | null => {
    const found = store.projectLinks.forTarget('database', 'connection', connectionId).flatMap((link) => {
      const floor = projects.floorFor(link.projectId, link.environmentKey);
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
  };

  const record = (decision: ApprovalDecision): void => {
    logger.info('Approval decided', {
      approvalId: decision.approvalId,
      applet: decision.request.applet,
      riskClass: decision.request.riskClass,
      rung: decision.rung,
      source: decision.source,
      outcome: decision.outcome,
    });
    if (!decision.protected) return;
    try {
      recorder.record(decision);
    } catch (error) {
      logger.warn('The approval recorder failed', {
        approvalId: decision.approvalId,
        error: error instanceof Error ? error.name : typeof error,
      });
    }
  };

  return {
    async requireApproval(input, origin, signal, prompt) {
      const parsed = ApprovalRequestSchema.safeParse(input);
      if (!parsed.success) throw invalidInput('the approval request', parsed.error);
      const request = parsed.data;
      const resolved = await resolve(request.context);
      const { policy, environment, projectId, key } = resolved;
      // Typed confirmation never degrades to a plain confirm: a blank name types the target instead.
      const typed = resolved.typed.trim() === '' ? request.target : resolved.typed;
      // One more floor when the action calls for it (a deploy whose migration preview failed, review of #147); the
      // rung's source stays where the rest came from, unless an unmet release gate is what raised it (WP 15.8).
      const own = policy.rungs[request.riskClass];
      const rung = request.atLeast === undefined ? own : stricterRung(own, request.atLeast);
      const source: RungSource =
        request.atLeastFrom === 'gate' && rung !== own ? 'gate' : policy.sources[request.riskClass];
      const approvalId = `apr_${randomUUID()}`;
      const decide = (outcome: ApprovalDecision['outcome']): void =>
        record({
          approvalId,
          request,
          outcome,
          rung,
          source,
          team: source === 'team' ? policy.team : null,
          protected: policy.protected,
          projectId,
          environmentKey: key,
          actor: { kind: 'user' },
          at: now().toISOString(),
        });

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
      // A supplied hash must match on every rung that asks; preview needs one.
      const preview = rung === 'preview' || request.previewHash !== undefined ? takePreview(request) : null;
      const team = source === 'team' && policy.team ? { team: policy.team } : {};
      let answer;
      try {
        answer = await prompts.ask<'confirm'>(
          origin,
          {
            kind: 'confirm',
            applet: request.applet,
            action: prompt?.action ?? request.summary.split('\n')[0] ?? request.summary,
            target: request.target,
            environment,
            ...(prompt === undefined ? { riskClass: request.riskClass } : {}),
            rung: rung === 'typed' ? 'typed' : 'confirm',
            rungSource: source,
            ...team,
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
        );
      } catch (error) {
        decide('cancelled');
        logger.debug('An approval prompt ended without an answer', {
          approvalId,
          code: isSuiteError(error) ? error.code : 'unknown',
        });
        throw error;
      }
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
    },

    registerPreview(input) {
      const parsed = PreviewRegistrationSchema.safeParse(input);
      if (!parsed.success) throw invalidInput('the preview', parsed.error);
      const registration = parsed.data;
      const key = previewKey(registration, registration.payloadHash);
      previews.delete(key);
      previews.set(key, { registration, registeredAt: now().getTime() });
      // Maps keep insertion order: the first key is the oldest.
      while (previews.size > MAX_PREVIEWS) {
        const oldest = previews.keys().next().value;
        if (oldest === undefined) break;
        previews.delete(oldest);
      }
      return { previewId: `prv_${randomUUID()}` };
    },

    async effective(context) {
      return (await resolve(context)).policy;
    },

    floorForConnection,

    connectionPolicy(connectionId) {
      const config = store.connections.get(connectionId);
      if (!config) throw suiteError('NOT_FOUND', `Connection ${connectionId} not found`);
      const floors = floorForConnection(connectionId);
      // The team named is the one whose `execute` rung is the merged one: that rung decides `protected`.
      const team = floors?.from.find((f) => f.rungs.execute === floors.floor.execute) ?? floors?.from[0];
      return effectivePolicy({
        tag: config.environment,
        environment: null,
        personal: store.settings.get()['safety.ladder'],
        floor:
          floors && team
            ? { projectName: team.projectName, environmentKey: team.environmentKey, rungs: floors.floor }
            : null,
      });
    },

    setRecorder(next) {
      recorder = next;
    },
  };
}

const PROTECTED_TAGS: ReadonlySet<EnvironmentTag> = new Set(['staging', 'production']);

/**
 * The coordinator's rule (review of #430): protected when its own tag is staging or production, when its effective
 * policy is, or when it is linked to a staging or production Project environment. The tag counts on its own, so
 * lowering production's execute rung to allow doesn't unprotect it. The mock and the UI use the same rule; agents (WP
 * 5.18) and AI (WP 5.16) both ask it before they read a connection.
 */
export function isProtectedConnection(
  services: Pick<CoreServices, 'store' | 'connections'>,
  connectionId: string,
): boolean {
  const config = services.store.connections.get(connectionId);
  if (config && PROTECTED_TAGS.has(config.environment)) return true;
  if (runtimeInternals(services).protection.connectionPolicy(connectionId).protected) return true;
  return linkedTags(services, connectionId).some((tag) => PROTECTED_TAGS.has(tag));
}
