import { suiteError, type EnvironmentTag } from '@suite/contracts';

import type { OriginPort } from '../services';
import type { AppStore } from '../store/types';
import type { PromptManager } from './prompts';

// Environment protection (suite integration design §4.3): applet core handlers call confirmForEnvironment before a
// risky action (running code, deploying). In an environment whose tag is in `protection.confirmTags` it asks the
// origin window with a `confirm` prompt and rejects PROMPT_CANCELLED when declined. The database applet's SQL safety gate is
// separate and unchanged.

export interface ProtectionRequest {
  applet: string;
  action: string;
  target: string;
  /** The active Project's environment, else the Server's or connection's own tag and a name to show. */
  context: { projectId: string; environmentKey: string } | { tag: EnvironmentTag; name: string };
}

export interface Protection {
  confirmForEnvironment(request: ProtectionRequest, origin: OriginPort, signal?: AbortSignal): Promise<void>;
}

export function createProtection(deps: { store: AppStore; prompts: PromptManager }): Protection {
  const { store, prompts } = deps;

  /** The environment's name and tag; a Project's environments as the core last read them. */
  const environmentOf = (context: ProtectionRequest['context']): { name: string; tag: EnvironmentTag } => {
    if ('tag' in context) return { name: context.name, tag: context.tag };
    const project = store.projects.get(context.projectId);
    if (!project) throw suiteError('NOT_FOUND', `Project ${context.projectId} not found`);
    const environment = project.data.environments.find((e) => e.key === context.environmentKey);
    if (!environment)
      throw suiteError(
        'NOT_FOUND',
        `Environment "${context.environmentKey}" not found in ${project.data.name}`,
      );
    return { name: environment.name, tag: environment.tag };
  };

  return {
    async confirmForEnvironment(request, origin, signal) {
      const environment = environmentOf(request.context);
      if (!store.settings.get()['protection.confirmTags'].includes(environment.tag)) return;
      const answer = await prompts.ask<'confirm'>(
        origin,
        {
          kind: 'confirm',
          applet: request.applet,
          action: request.action,
          target: request.target,
          environment,
        },
        signal,
      );
      if (!answer.confirmed) throw suiteError('PROMPT_CANCELLED', `${request.action} was not confirmed`);
    },
  };
}
