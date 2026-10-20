import type { ProjectEnvironment, PromptRequest, PromptResponse } from '@suite/contracts';

import { createProjectsService } from '#core/projects/service';
import { createPromptManager } from '#core/runtime/prompts';
import { createProtection } from '#core/runtime/protection';
import { createMemoryStore } from '#core/store/memory';
import { recordingEvents, recordingLogger, savedGrants } from '../runtime/fakes';

// F3's real safety ladder for the code applet's tests (query-lens design §5.13): requireApproval and registerPreview
// with the default policy, a Project with local, staging and production environments, and a fake person answering
// the prompts.

export type ConfirmRequest = Extract<PromptRequest, { kind: 'confirm' }>;

export const ENVIRONMENTS: ProjectEnvironment[] = [
  { key: 'local', name: 'Local', tag: 'local' },
  { key: 'staging', name: 'Staging', tag: 'staging' },
  { key: 'production', name: 'Production', tag: 'production' },
];

/** Confirms every prompt, typing the expected name when the rung is typed. */
export const confirmAll = (request: ConfirmRequest): PromptResponse =>
  request.rung === 'typed'
    ? { kind: 'confirm', confirmed: true, typedText: request.typed?.expected ?? '' }
    : { kind: 'confirm', confirmed: true };

export function realLadder(answer: (request: ConfirmRequest) => PromptResponse = confirmAll) {
  const store = createMemoryStore();
  const events = recordingEvents();
  const logger = recordingLogger();
  const prompts = createPromptManager({ events });
  const projects = createProjectsService({ store, events, logger, grants: savedGrants(store) });
  const requests: ConfirmRequest[] = [];
  events.toOrigin = (origin, event, payload) => {
    if (event !== 'prompt.request') return;
    const request = payload as ConfirmRequest;
    requests.push(request);
    queueMicrotask(() => prompts.respond(origin, request.promptId, answer(request)));
  };
  const clock = { now: Date.parse('2026-10-19T10:00:00.000Z') };
  const protection = createProtection({ store, prompts, projects, logger, now: () => new Date(clock.now) });
  // A Project whose folder is gone keeps its environments as they are.
  const project = store.projects.insert({
    rootPath: `/nowhere/shop-${Math.random().toString(36).slice(2)}`,
    data: {
      name: 'shop',
      color: null,
      environments: structuredClone(ENVIRONMENTS),
      detected: {
        laravel: true,
        phpConstraint: null,
        nodeEngines: null,
        gitRemote: null,
        defaultBranch: null,
        envDatabase: null,
      },
      lastGoodFile: null,
    },
  });
  const context = (environmentKey: string) => ({ projectId: project.id, environmentKey });
  return { protection, requests, clock, context, logger };
}
