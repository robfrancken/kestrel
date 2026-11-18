import { getActivePinia } from 'pinia';
import { afterEach, describe, expect, it } from 'vitest';

import { usePromptsStore } from '../composables/prompts';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  key,
  mountConnections,
  promptEvents,
  settle,
  type,
  waitFor,
  watchRequests,
  type TestApp,
} from './helpers';

// WP 1.11 scope item 5, acceptance criteria 3 and 4, Review Focus 2 and 3: the prompt dialogs always settle.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const { prodEu, devMaria, localSqlite } = CONNECTION_IDS;

async function until(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await settle(10);
  }
}

const open = (id: string): Promise<unknown> =>
  app?.shell.commands.execute('connections.open', { connectionId: id }) ?? Promise.resolve();

describe('host key prompt', () => {
  it('shows the key, and "Accept and save" proceeds and adds it to known hosts', async () => {
    app = await mountConnections();
    const done = open(prodEu);
    const prompt = await waitFor('connections.prompt.hostKey', 5000);
    expect(prompt.textContent).toContain('bastion.eu.example.com');
    expect(prompt.textContent).toContain('22');
    expect(prompt.textContent).toContain('ssh-ed25519');
    expect(prompt.textContent).toContain('SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU');
    expect(prompt.textContent).toContain('first time connecting to this server');
    await click('connections.prompt.hostKey.acceptAndSave');
    await done;
    await settle();
    expect(app.shell.workspace.activeConnectionId).toBe(prodEu);
    expect(
      app.mock.state.knownHosts.some((k) => k.host === 'bastion.eu.example.com' && k.source === 'suite'),
    ).toBe(true);
    expect(byTestId('connections.prompt.hostKey')).toBeNull();
  });

  it('"Accept once" proceeds without saving the key', async () => {
    app = await mountConnections();
    const done = open(prodEu);
    await waitFor('connections.prompt.hostKey', 5000);
    await click('connections.prompt.hostKey.acceptOnce');
    await done;
    expect(app.shell.workspace.activeConnectionId).toBe(prodEu);
    expect(app.mock.state.knownHosts.some((k) => k.host === 'bastion.eu.example.com')).toBe(false);
  });

  it('cancelling returns quietly to where the user was: no error, no connection, no key kept', async () => {
    app = await mountConnections();
    const done = open(prodEu);
    await waitFor('connections.prompt.hostKey', 5000);
    await click('connections.prompt.hostKey.cancel');
    await done;
    await settle();
    expect(app.shell.workspace.activeConnectionId).toBeNull();
    expect(byTestId('connections.opening')).toBeNull();
    expect(byTestId('connections.opening.error')).toBeNull();
    expect(app.mock.state.knownHosts.some((k) => k.host === 'bastion.eu.example.com')).toBe(false);
    expect(byTestId('connections.welcome')).not.toBeNull();
    // The next open asks again.
    const again = open(prodEu);
    await waitFor('connections.prompt.hostKey', 5000);
    await click('connections.prompt.hostKey.acceptOnce');
    await again;
    expect(app.shell.workspace.activeConnectionId).toBe(prodEu);
  });

  it('closing the dialog with Escape rejects the key', async () => {
    app = await mountConnections();
    const requests = watchRequests(app);
    const done = open(prodEu);
    await waitFor('connections.prompt.hostKey', 5000);
    key(document.activeElement ?? document.body, 'Escape');
    await done;
    const respond = requests.find((r) => r.method === 'prompts.respond')?.params as { response: unknown };
    expect(respond.response).toEqual({ kind: 'hostKey', decision: 'reject' });
    expect(byTestId('connections.prompt.hostKey')).toBeNull();
  });
});

describe('secret prompt', () => {
  it('asks for the password, with "remember", and connects', async () => {
    app = await mountConnections();
    const done = open(devMaria);
    const prompt = await waitFor('connections.prompt.secret', 5000);
    expect(prompt.textContent).toContain('Password for root@localhost');
    const input = byTestId('connections.prompt.secret.input') as HTMLInputElement;
    expect(input.type).toBe('password');
    await type(input, 'pr0mpted');
    expect(JSON.stringify(getActivePinia()?.state.value)).not.toContain('pr0mpted');
    await click('connections.prompt.secret.remember');
    await click('connections.prompt.secret.submit');
    await done;
    expect(app.shell.workspace.activeConnectionId).toBe(devMaria);
    expect(app.mock.state.connections.get(devMaria)?.storedSecrets).toContain('dbPassword');
  });

  it('cancelling fails the open with a clear message', async () => {
    app = await mountConnections();
    const done = open(devMaria);
    await waitFor('connections.prompt.secret', 5000);
    await click('connections.prompt.secret.cancel');
    await done;
    expect(app.shell.workspace.activeConnectionId).toBeNull();
    expect((await waitFor('connections.opening.error')).textContent).toContain('No password entered');
  });
});

describe('keyboard-interactive prompt', () => {
  const request = {
    promptId: 'p-ki',
    kind: 'keyboardInteractive' as const,
    connectionId: null,
    hop: 0,
    name: 'Duo two-factor',
    instructions: 'Answer both questions.',
    prompts: [
      { prompt: 'Verification code:', echo: true },
      { prompt: 'Password:', echo: false },
    ],
  };

  it('shows each prompt, masking the ones without echo, and answers', async () => {
    app = await mountConnections();
    const requests = watchRequests(app);
    promptEvents(app).emit('prompt.request', request);
    const prompt = await waitFor('connections.prompt.keyboardInteractive');
    expect(prompt.textContent).toContain('Duo two-factor');
    expect(prompt.textContent).toContain('Answer both questions.');
    expect((byTestId('connections.prompt.keyboardInteractive.answer.0') as HTMLInputElement).type).toBe(
      'text',
    );
    expect((byTestId('connections.prompt.keyboardInteractive.answer.1') as HTMLInputElement).type).toBe(
      'password',
    );
    await type(byTestId('connections.prompt.keyboardInteractive.answer.0'), '123456');
    await type(byTestId('connections.prompt.keyboardInteractive.answer.1'), 'pw');
    await click('connections.prompt.keyboardInteractive.submit');
    await until(() => requests.some((r) => r.method === 'prompts.respond'));
    expect(requests.find((r) => r.method === 'prompts.respond')?.params).toEqual({
      promptId: 'p-ki',
      response: { kind: 'keyboardInteractive', answers: ['123456', 'pw'] },
    });
    expect(byTestId('connections.prompt.keyboardInteractive')).toBeNull();
  });

  it('cancelling answers null', async () => {
    app = await mountConnections();
    const requests = watchRequests(app);
    promptEvents(app).emit('prompt.request', request);
    await waitFor('connections.prompt.keyboardInteractive');
    await click('connections.prompt.keyboardInteractive.cancel');
    await until(() => requests.some((r) => r.method === 'prompts.respond'));
    expect(requests.find((r) => r.method === 'prompts.respond')?.params).toEqual({
      promptId: 'p-ki',
      response: { kind: 'keyboardInteractive', answers: null },
    });
  });

  it('closes when the core cancels the prompt', async () => {
    app = await mountConnections();
    const events = promptEvents(app);
    events.emit('prompt.request', request);
    await waitFor('connections.prompt.keyboardInteractive');
    events.emit('prompt.cancelled', { promptId: 'p-ki' });
    await until(() => byTestId('connections.prompt.keyboardInteractive') === null);
  });

  it('shows prompts while a connection is open, too', async () => {
    app = await mountConnections();
    await open(localSqlite);
    expect(app.shell.workspace.activeConnectionId).toBe(localSqlite);
    promptEvents(app).emit('prompt.request', request);
    await waitFor('connections.prompt.keyboardInteractive', 5000);
  });
});

describe('prompts another feature answers (suite integration I4)', () => {
  it('ignores confirm prompts and Server secrets', async () => {
    app = await mountConnections();
    const events = promptEvents(app);
    events.emit('prompt.request', {
      promptId: 'p-confirm',
      kind: 'confirm',
      applet: 'code',
      action: 'Run',
      target: 'x',
      environment: { name: 'Production', tag: 'production' },
    });
    events.emit('prompt.request', {
      promptId: 'p-server',
      kind: 'secret',
      connectionId: null,
      serverId: 's1',
      secret: 'password',
      label: 'Password for deploy@shop-prod',
      canRemember: true,
    });
    await settle(20);
    expect(usePromptsStore().queue).toEqual([]);
    expect(byTestId('connections.prompt.secret')).toBeNull();
  });
});

describe("prompts and another feature's dialog (C2 gap 2 follow-up)", () => {
  function otherDialog(): HTMLElement {
    const other = document.createElement('div');
    other.setAttribute('role', 'dialog');
    other.dataset.testid = 'someone.else';
    document.body.append(other);
    return other;
  }

  it('a background open waits while another dialog is open, so focus stays where the user put it', async () => {
    app = await mountConnections();
    const other = otherDialog();
    const done = app.shell.commands.execute('connections.open', { connectionId: devMaria, background: true });
    await settle(300);
    expect(byTestId('connections.prompt.secret')).toBeNull();
    expect(byTestId('connections.opening')).toBeNull();
    other.remove();
    await waitFor('connections.prompt.secret', 5000);
    await click('connections.prompt.secret.cancel');
    await done;
  });

  it("an open the user started asks at once, even from another feature's dialog", async () => {
    app = await mountConnections();
    const other = otherDialog();
    const done = open(devMaria);
    await waitFor('connections.prompt.secret', 5000);
    await click('connections.prompt.secret.cancel');
    await done;
    other.remove();
  });
});
