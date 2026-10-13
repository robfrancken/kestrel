import type { PromptRequest } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { usePromptsStore } from '../../../applets/database/features/connections/composables/prompts';
import { byTestId, click, mountProjects, SAVED_SERVER_IDS, settle, until, waitFor, type TestApp } from './helpers';

// Suite integration §3.5 and §4.3, I4 task 5, Review Focus 4: the confirm and Server-secret prompts.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

type Ask = Omit<Extract<PromptRequest, { kind: 'confirm' }>, 'promptId'>;
const confirmRequest: Ask = {
  kind: 'confirm',
  applet: 'code',
  action: 'Run scratchpad',
  target: 'scratch.php',
  environment: { name: 'Production', tag: 'production' },
};

/** Asks this window, as an applet's core handler would through confirmForEnvironment. */
const ask = (request: Ask = confirmRequest) => {
  if (!app) throw new Error('no app');
  return app.mock.state.prompts.ask<'confirm'>(app.origin(), request);
};

describe('confirm prompt', () => {
  it('shows the applet, action, target and environment; Run confirms', async () => {
    app = await mountProjects();
    const answer = ask();
    const dialog = await waitFor('projects.confirm');
    expect(dialog.textContent).toContain('Run scratchpad');
    expect(dialog.textContent).toContain('scratch.php');
    expect(byTestId('projects.confirm.environment')?.textContent).toContain('Production');
    await click('projects.confirm.run');
    expect(await answer).toEqual({ kind: 'confirm', confirmed: true });
    await until(() => byTestId('projects.confirm') === null);
  });

  it('Escape and Cancel decline', async () => {
    app = await mountProjects();
    const first = ask();
    await waitFor('projects.confirm');
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(await first).toEqual({ kind: 'confirm', confirmed: false });
    const second = ask();
    await until(() => byTestId('projects.confirm') !== null);
    await click('projects.confirm.cancel');
    expect(await second).toEqual({ kind: 'confirm', confirmed: false });
  });

  it('works with labs.projects off', async () => {
    app = await mountProjects({ settings: { 'labs.projects': false } });
    const answer = ask();
    await click('projects.confirm.run');
    expect(await answer).toEqual({ kind: 'confirm', confirmed: true });
  });

  it('queues: the second waits until the first settles, and a cancelled one goes away', async () => {
    app = await mountProjects();
    const first = ask();
    const second = ask({ ...confirmRequest, target: 'second.php' });
    expect((await waitFor('projects.confirm')).textContent).toContain('scratch.php');
    await click('projects.confirm.run');
    await first;
    await until(() => byTestId('projects.confirm')?.textContent?.includes('second.php') === true);
    await click('projects.confirm.cancel');
    expect(await second).toEqual({ kind: 'confirm', confirmed: false });
  });

  it('the connections feature never queues it', async () => {
    app = await mountProjects();
    void ask().catch(() => undefined);
    await waitFor('projects.confirm');
    expect(usePromptsStore().queue).toEqual([]);
  });
});

describe('Server-secret prompt', () => {
  it('asks for a Server password from Test and answers with it, never keeping it', async () => {
    app = await mountProjects();
    const server = app.mock.state.savedServers.get(SAVED_SERVER_IDS.shopProd);
    if (server) server.auth = 'password';
    const testing = app.shell.core.client.servers.test({ id: SAVED_SERVER_IDS.shopProd });
    await waitFor('projects.prompt.secret');
    expect(usePromptsStore().queue).toEqual([]);
    const input = byTestId('projects.prompt.secret.input') as HTMLInputElement;
    input.value = 'hunter2';
    await click('projects.prompt.secret.submit');
    await expect(testing).resolves.toMatchObject({ ok: true });
    expect(input.value).toBe('');
    await settle();
    expect(byTestId('projects.prompt.secret')).toBeNull();
  });

  it('Cancel fails the action with PROMPT_CANCELLED', async () => {
    app = await mountProjects();
    const server = app.mock.state.savedServers.get(SAVED_SERVER_IDS.shopProd);
    if (server) server.auth = 'password';
    const failed = app.shell.core.client.servers.test({ id: SAVED_SERVER_IDS.shopProd }).catch((e: unknown) => e);
    await click('projects.prompt.secret.cancel');
    expect(await failed).toMatchObject({ code: 'PROMPT_CANCELLED' });
  });
});
