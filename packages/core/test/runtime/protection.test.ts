import type { PromptRequest, PromptResponse } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createProtection } from '../../src/runtime/protection';
import { createPromptManager } from '../../src/runtime/prompts';
import { createMemoryStore } from '../../src/store/memory';
import { recordingEvents, windowA } from './fakes';

// confirmForEnvironment (suite integration design §4.3).

function setup(confirmed: boolean | null = true) {
  const store = createMemoryStore();
  const events = recordingEvents();
  const prompts = createPromptManager({ events });
  const requests: PromptRequest[] = [];
  events.toOrigin = (origin, event, payload) => {
    if (event !== 'prompt.request') return;
    const request = payload as PromptRequest;
    requests.push(request);
    const response: PromptResponse | null = confirmed === null ? null : { kind: 'confirm', confirmed };
    if (response) queueMicrotask(() => prompts.respond(origin, request.promptId, response));
  };
  return { store, requests, protection: createProtection({ store, prompts }) };
}

const request = (
  context: Parameters<ReturnType<typeof createProtection>['confirmForEnvironment']>[0]['context'],
) => ({
  applet: 'code',
  action: 'run',
  target: 'scratch.php',
  context,
});

describe('confirmForEnvironment', () => {
  it('asks before a risky action in production, and resolves when confirmed', async () => {
    const { protection, requests } = setup(true);
    await protection.confirmForEnvironment(request({ tag: 'production', name: 'web-1' }), windowA);
    expect(requests).toEqual([
      {
        promptId: expect.any(String) as string,
        kind: 'confirm',
        applet: 'code',
        action: 'run',
        target: 'scratch.php',
        environment: { name: 'web-1', tag: 'production' },
      },
    ]);
  });

  it('rejects PROMPT_CANCELLED when declined', async () => {
    const { protection } = setup(false);
    await expect(
      protection.confirmForEnvironment(request({ tag: 'production', name: 'web-1' }), windowA),
    ).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
  });

  it('does not ask for staging by default', async () => {
    const { protection, requests } = setup(null);
    await protection.confirmForEnvironment(request({ tag: 'staging', name: 'stage' }), windowA);
    expect(requests).toEqual([]);
  });

  it('asks for every tag in protection.confirmTags', async () => {
    const { protection, requests, store } = setup(true);
    store.settings.set('protection.confirmTags', ['staging']);
    await protection.confirmForEnvironment(request({ tag: 'staging', name: 'stage' }), windowA);
    await protection.confirmForEnvironment(request({ tag: 'production', name: 'prod' }), windowA);
    expect(requests.map((r) => r.kind === 'confirm' && r.environment.tag)).toEqual(['staging']);
  });

  it("uses the Project environment's tag and name", async () => {
    const { protection, requests, store } = setup(true);
    const project = store.projects.insert({
      rootPath: '/code/shop',
      data: {
        name: 'shop',
        color: null,
        environments: [
          { key: 'local', name: 'Local', tag: 'local' },
          { key: 'live', name: 'Live shop', tag: 'production' },
        ],
        detected: {
          laravel: false,
          phpConstraint: null,
          nodeEngines: null,
          gitRemote: null,
          defaultBranch: null,
          envDatabase: null,
        },
        lastGoodFile: null,
      },
    });
    await protection.confirmForEnvironment(
      request({ projectId: project.id, environmentKey: 'local' }),
      windowA,
    );
    expect(requests).toEqual([]);
    await protection.confirmForEnvironment(
      request({ projectId: project.id, environmentKey: 'live' }),
      windowA,
    );
    expect(requests).toEqual([
      expect.objectContaining({ environment: { name: 'Live shop', tag: 'production' } }),
    ]);
    await expect(
      protection.confirmForEnvironment(request({ projectId: project.id, environmentKey: 'nope' }), windowA),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      protection.confirmForEnvironment(request({ projectId: 'nope', environmentKey: 'live' }), windowA),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
