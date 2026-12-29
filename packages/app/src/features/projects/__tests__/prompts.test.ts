import type { PromptRequest } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { PRIMARY_BUTTON } from '#app/shared/components/__tests__/buttons';
import {
  byTestId,
  click,
  mountProjects,
  SAVED_SERVER_IDS,
  settle,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Suite integration §3.5 and §4.3, I4 task 5, Review Focus 4: the confirm and Server-secret prompts. Suite principles
// §4.4 (F3 Review Focus 5): the safety ladder's typed and preview states, the summary and where the rung came from.

// A test past its time keeps running in the background: Vitest can't stop it. When the Mac slept mid-run (dev run
// 2026-11-14 night), one did, and through a shared `app` it asked its prompts into the next tests' windows. So each
// test holds its own app, and a test whose mount ends after the test did unmounts it and stops there.
let current: TestApp | null = null;
let ended = 0;
afterEach(() => {
  ended += 1;
  current?.unmount();
  current = null;
});

async function mount(options?: Parameters<typeof mountProjects>[0]): Promise<TestApp> {
  const mine = ended;
  const app = await mountProjects(options);
  if (mine !== ended) {
    app.unmount();
    throw new Error('This test ended before its app mounted');
  }
  current = app;
  return app;
}

type Ask = Omit<Extract<PromptRequest, { kind: 'confirm' }>, 'promptId'>;
const confirmRequest: Ask = {
  kind: 'confirm',
  applet: 'code',
  action: 'Run scratchpad',
  target: 'scratch.php',
  environment: { name: 'Production', tag: 'production' },
};

/** Asks `app`'s window, as an applet's core code would through requireApproval. */
const ask = (app: TestApp, request: Ask = confirmRequest) =>
  app.mock.state.prompts.ask<'confirm'>(app.origin(), request);

describe('confirm prompt', () => {
  it('shows the applet, action, target and environment; Run confirms', async () => {
    const app = await mount();
    const answer = ask(app);
    const dialog = await waitFor('projects.confirm');
    expect(dialog.textContent).toContain('Run scratchpad');
    expect(dialog.textContent).toContain('scratch.php');
    expect(byTestId('projects.confirm.environment')?.textContent).toContain('Production');
    await click('projects.confirm.run');
    expect(await answer).toEqual({ kind: 'confirm', confirmed: true });
    await until(() => byTestId('projects.confirm') === null);
  });

  it('Escape and Cancel decline', async () => {
    const app = await mount();
    const first = ask(app);
    await waitFor('projects.confirm');
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(await first).toEqual({ kind: 'confirm', confirmed: false });
    const second = ask(app);
    await until(() => byTestId('projects.confirm') !== null);
    await click('projects.confirm.cancel');
    expect(await second).toEqual({ kind: 'confirm', confirmed: false });
  });

  it('works with labs.projects off', async () => {
    const app = await mount({ settings: { 'labs.projects': false } });
    const answer = ask(app);
    await click('projects.confirm.run');
    expect(await answer).toEqual({ kind: 'confirm', confirmed: true });
  });

  it('queues: the second waits until the first settles, and a cancelled one goes away', async () => {
    const app = await mount();
    const first = ask(app);
    const second = ask(app, { ...confirmRequest, target: 'second.php' });
    expect((await waitFor('projects.confirm')).textContent).toContain('scratch.php');
    await click('projects.confirm.run');
    await first;
    await until(() => byTestId('projects.confirm')?.textContent?.includes('second.php') === true);
    await click('projects.confirm.cancel');
    expect(await second).toEqual({ kind: 'confirm', confirmed: false });
  });

  it('only this feature shows it', async () => {
    const app = await mount();
    void ask(app).catch(() => undefined);
    await waitFor('projects.confirm');
    expect(document.querySelector('[data-testid^="connections.prompt"]')).toBeNull();
  });
});

/** Sets an input's value as typing would. */
function type(testId: string, value: string): void {
  const input = byTestId(testId) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const ladderRequest: Ask = {
  ...confirmRequest,
  action: 'users on shop · Production',
  riskClass: 'execute',
  rung: 'confirm',
  rungSource: 'default',
  summary: 'users on shop · Production',
};

describe('confirm prompt: the safety ladder (F3)', () => {
  it("titles itself with the risk class as the ladder names it, never the core's summary", async () => {
    const app = await mount();
    void ask(app, { ...ladderRequest, action: 'dryRun · echo 1;', summary: 'dryRun · echo 1;' });
    await waitFor('projects.confirm');
    const title = document.querySelector('[data-testid="projects.confirm"] h2')?.textContent ?? '';
    expect(title).toBe('Confirm: Run code');
    expect(byTestId('projects.confirm.run')?.textContent?.trim()).toBe('Run code');
    await click('projects.confirm.cancel');
    await until(() => byTestId('projects.confirm') === null);
    void ask(app, { ...ladderRequest, riskClass: 'destructive' });
    await waitFor('projects.confirm');
    expect(document.querySelector('[data-testid="projects.confirm"] h2')?.textContent).toBe(
      'Confirm: Destructive',
    );
    expect(byTestId('projects.confirm.run')?.textContent?.trim()).toBe('Run destructive change');
  });

  it('typed: Run stays disabled until the expected text is typed, Enter does nothing before, and the answer carries it', async () => {
    const app = await mount();
    let settled = false;
    const answer = ask(app, { ...ladderRequest, rung: 'typed', typed: { expected: 'production' } }).finally(
      () => {
        settled = true;
      },
    );
    await waitFor('projects.confirm');
    expect(byTestId('projects.confirm.typedExplanation')?.textContent).toContain('production');
    const run = byTestId('projects.confirm.run') as HTMLButtonElement;
    expect(run.disabled).toBe(true);
    type('projects.confirm.typed', 'Production');
    await settle();
    expect(run.disabled).toBe(true);
    // v2 (board OrbConfirm): the field counts what is typed against the name, and says it doesn't match yet.
    expect(byTestId('projects.confirm.counter')?.textContent).toBe('10/10');
    expect(byTestId('projects.confirm.typed')?.getAttribute('aria-invalid')).toBe('true');
    byTestId('projects.confirm.typed')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    await settle(50);
    expect(settled).toBe(false);
    type('projects.confirm.typed', '  production ');
    await settle();
    expect(run.disabled).toBe(false);
    byTestId('projects.confirm.typed')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
    );
    expect(await answer).toEqual({ kind: 'confirm', confirmed: true, typedText: 'production' });
  });

  it('preview: shows what was previewed and how long ago', async () => {
    const app = await mount();
    const registeredAt = new Date(Date.now() - 3 * 60 * 1000).toISOString();
    void ask(app, { ...ladderRequest, preview: { summary: 'UPDATE orders … (3 rows)', registeredAt } });
    await waitFor('projects.confirm');
    const preview = byTestId('projects.confirm.preview')?.textContent ?? '';
    expect(preview).toContain('UPDATE orders … (3 rows)');
    expect(preview).toContain('3 minutes ago');
  });

  it('preview: gives only its age when it previewed what the summary shows', async () => {
    const app = await mount();
    const registeredAt = new Date().toISOString();
    void ask(app, { ...ladderRequest, preview: { summary: ladderRequest.summary ?? '', registeredAt } });
    await waitFor('projects.confirm');
    expect(byTestId('projects.confirm.summary')?.textContent).toBe(ladderRequest.summary);
    expect(byTestId('projects.confirm.preview')?.textContent?.trim()).toBe('Previewed just now.');
  });

  it('shows the summary as plain text', async () => {
    const app = await mount();
    void ask(app, { ...ladderRequest, summary: '<script>window.hacked = true</script>\nsecond <b>line</b>' });
    const dialog = await waitFor('projects.confirm');
    const summary = byTestId('projects.confirm.summary');
    expect(summary?.textContent).toBe('<script>window.hacked = true</script>\nsecond <b>line</b>');
    expect(dialog.querySelector('script, b')).toBeNull();
  });

  it('says where the rung came from', async () => {
    const app = await mount();
    const source = async (extra: Partial<Ask>) => {
      const answer = ask(app, { ...ladderRequest, ...extra });
      const text = (await waitFor('projects.confirm.source')).textContent ?? '';
      await click('projects.confirm.cancel');
      await answer;
      await until(() => byTestId('projects.confirm') === null);
      return text;
    };
    expect(await source({ rungSource: 'default' })).toContain('Default for Production');
    expect(await source({ rungSource: 'personal' })).toContain('Set by you');
    expect(
      await source({ rungSource: 'team', team: { projectName: 'shop', environmentKey: 'production' } }),
    ).toContain('The team’s project file for shop requires this');
    // Deploy WP 15.8: an unmet required release gate raised the rung.
    expect(await source({ rungSource: 'gate' })).toContain(
      'A required release gate isn’t met, so this asks for more',
    );
  });

  it('a prompt without the ladder fields renders as before', async () => {
    const app = await mount();
    void ask(app);
    await waitFor('projects.confirm');
    for (const id of ['summary', 'source', 'preview', 'typed', 'typedExplanation'])
      expect(byTestId(`projects.confirm.${id}`), id).toBeNull();
    expect((byTestId('projects.confirm.run') as HTMLButtonElement).disabled).toBe(false);
    // Its button names the action, as the title does.
    expect(byTestId('projects.confirm.run')?.textContent?.trim()).toBe('Run scratchpad');
  });
});

describe('prompt dialogs: one confirming button (D4)', () => {
  it('the confirm prompt confirms with the soft destructive button and has no default one', async () => {
    const app = await mount();
    void ask(app);
    const dialog = await waitFor('projects.confirm');
    expect(byTestId('projects.confirm.run')?.getAttribute('data-variant')).toBe('destructive');
    expect(dialog.querySelectorAll(PRIMARY_BUTTON)).toHaveLength(0);
    await click('projects.confirm.cancel');
  });

  // Hunt 7 S4: sharing a site asked "Confirm: Deploy" with a red Deploy button. A prompt the core names by its action
  // (no risk class) asks about that action, with a neutral button outside production.
  it('a prompt named by its action asks about it, with a neutral button outside production', async () => {
    const app = await mount();
    void ask(app, {
      ...confirmRequest,
      applet: 'sites',
      action: 'Share plain',
      target: 'plain',
      environment: { name: 'Local', tag: 'local' },
      rung: 'confirm',
      rungSource: 'default',
      summary: 'Share plain through the local network on 192.168.0.140 for 15 minutes, with a share key.',
    });
    const dialog = await waitFor('projects.confirm');
    expect(dialog.textContent).toContain('Confirm: Share plain');
    expect(dialog.textContent).not.toContain('Deploy');
    expect(byTestId('projects.confirm.run')?.textContent?.trim()).toBe('Share plain');
    expect(byTestId('projects.confirm.run')?.matches(PRIMARY_BUTTON)).toBe(true);
    expect(dialog.querySelectorAll('[data-variant="destructive"]')).toHaveLength(0);
    await click('projects.confirm.cancel');
  });

  it('the Server-secret prompt has one default button', async () => {
    const app = await mount();
    const server = app.mock.state.savedServers.get(SAVED_SERVER_IDS.shopProd);
    if (server) server.auth = 'password';
    void app.shell.core.client.servers.test({ id: SAVED_SERVER_IDS.shopProd }).catch(() => undefined);
    const dialog = await waitFor('projects.prompt.secret');
    expect(dialog.querySelectorAll(PRIMARY_BUTTON)).toHaveLength(1);
    expect(byTestId('projects.prompt.secret.submit')?.matches(PRIMARY_BUTTON)).toBe(true);
    await click('projects.prompt.secret.cancel');
  });
});

describe('Server-secret prompt', () => {
  it('asks for a Server password from Test and answers with it, never keeping it', async () => {
    const app = await mount();
    const server = app.mock.state.savedServers.get(SAVED_SERVER_IDS.shopProd);
    if (server) server.auth = 'password';
    const testing = app.shell.core.client.servers.test({ id: SAVED_SERVER_IDS.shopProd });
    await waitFor('projects.prompt.secret');
    expect(byTestId('connections.prompt.secret')).toBeNull();
    const input = byTestId('projects.prompt.secret.input') as HTMLInputElement;
    input.value = 'hunter2';
    await click('projects.prompt.secret.submit');
    await expect(testing).resolves.toMatchObject({ ok: true });
    expect(input.value).toBe('');
    await settle();
    expect(byTestId('projects.prompt.secret')).toBeNull();
  });

  it('Cancel fails the action with PROMPT_CANCELLED', async () => {
    const app = await mount();
    const server = app.mock.state.savedServers.get(SAVED_SERVER_IDS.shopProd);
    if (server) server.auth = 'password';
    const failed = app.shell.core.client.servers
      .test({ id: SAVED_SERVER_IDS.shopProd })
      .catch((e: unknown) => e);
    await click('projects.prompt.secret.cancel');
    expect(await failed).toMatchObject({ code: 'PROMPT_CANCELLED' });
  });
});
