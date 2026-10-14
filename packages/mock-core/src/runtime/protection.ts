import {
  effectivePolicy,
  mergeFloors,
  suiteError,
  type ApprovalContext,
  type EffectiveSafetyPolicy,
  type EnvironmentTag,
  type SafetyFloor,
  type TeamOrigin,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { projectFileAt, projectRecord, projectView } from './projects';
import type { MockState } from './state';

// The safety ladder in the mock (suite principles §4): the twin of the core's runtime/protection.ts. A team floor comes
// from the folder's project file; the mock's files are fixtures, so there is no last valid copy to fall back to.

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
): { floor: SafetyFloor; from: TeamOrigin[] } | null {
  const found = mock.projectLinks
    .filter((l) => l.applet === 'database' && l.kind === 'connection' && l.targetId === connectionId)
    .flatMap((link) => {
      const floor = floorFor(mock, link.projectId, link.environmentKey);
      return floor ? [{ ...floor, environmentKey: link.environmentKey }] : [];
    });
  if (found.length === 0) return null;
  return {
    floor: mergeFloors(found.map((f) => f.rungs)),
    from: found.map((f) => ({ projectName: f.projectName, environmentKey: f.environmentKey })),
  };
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

export interface ProtectedAction {
  /** An applet id: 'code', 'sites'… */
  applet: string;
  action: string;
  /** What the action runs against, as the prompt shows it. */
  target: string;
  context: ApprovalContext;
}

/** @deprecated I2's check, until the code applet's call site moves to requireApproval. */
export async function confirmForEnvironment(
  mock: MockState,
  request: ProtectedAction,
  origin: OriginPort,
  signal?: AbortSignal,
): Promise<void> {
  const { environment } = effective(mock, request.context);
  if (!mock.settings['protection.confirmTags'].includes(environment.tag)) return;
  const answer = await mock.prompts.ask<'confirm'>(
    origin,
    { kind: 'confirm', applet: request.applet, action: request.action, target: request.target, environment },
    signal,
  );
  if (!answer.confirmed) throw suiteError('PROMPT_CANCELLED', `${environment.name}: not confirmed`);
}
