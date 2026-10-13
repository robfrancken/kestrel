import { suiteError, type EnvironmentTag } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { projectRecord, projectView } from './projects';
import type { MockState } from './state';

// Environment protection (suite integration design §4.3): the mock twin of the core's confirmForEnvironment. Any
// applet calls it before acting on a Project environment or a tagged target.

export interface ProtectedAction {
  /** An applet id: 'code', 'sites'… */
  applet: string;
  action: string;
  /** What the action runs against, as the prompt shows it. */
  target: string;
  context: { projectId: string; environmentKey: string } | { tag: EnvironmentTag; name: string };
}

/** Asks `origin` to confirm when the environment's tag is in `protection.confirmTags`; PROMPT_CANCELLED on a no. */
export async function confirmForEnvironment(
  mock: MockState,
  request: ProtectedAction,
  origin: OriginPort,
  signal?: AbortSignal,
): Promise<void> {
  const { context } = request;
  let environment: { name: string; tag: EnvironmentTag };
  if ('tag' in context) environment = { name: context.name, tag: context.tag };
  else {
    const project = projectView(mock, projectRecord(mock, context.projectId));
    const found = project.environments.find((e) => e.key === context.environmentKey);
    if (!found)
      throw suiteError('NOT_FOUND', `Environment "${context.environmentKey}" not found in ${project.name}`);
    environment = { name: found.name, tag: found.tag };
  }
  if (!mock.settings['protection.confirmTags'].includes(environment.tag)) return;
  const answer = await mock.prompts.ask<'confirm'>(
    origin,
    { kind: 'confirm', applet: request.applet, action: request.action, target: request.target, environment },
    signal,
  );
  if (!answer.confirmed) throw suiteError('PROMPT_CANCELLED', `${environment.name}: not confirmed`);
}
