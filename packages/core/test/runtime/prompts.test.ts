import { PROMPT_TIMEOUT_MS } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPromptManager } from '#core/runtime/prompts';
import { recordingEvents, windowA, windowB } from './fakes';

const hostKey = {
  kind: 'hostKey' as const,
  connectionId: 'c',
  hop: 0,
  host: 'bastion',
  port: 22,
  keyType: 'ssh-ed25519',
  fingerprintSha256: 'SHA256:abc',
};

function setup() {
  const events = recordingEvents();
  const prompts = createPromptManager({ events });
  const promptIdOf = (index = 0): string =>
    (events.of('prompt.request')[index]?.payload as { promptId: string }).promptId;
  return { events, prompts, promptIdOf };
}

describe('prompt manager', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sends prompt.request only to the origin window, and respond resolves it', async () => {
    const { events, prompts, promptIdOf } = setup();
    const answer = prompts.ask(windowA, hostKey);
    expect(events.sent).toEqual([
      { to: windowA.id, event: 'prompt.request', payload: { ...hostKey, promptId: promptIdOf() } },
    ]);
    prompts.respond(windowA, promptIdOf(), { kind: 'hostKey', decision: 'acceptOnce' });
    await expect(answer).resolves.toEqual({ kind: 'hostKey', decision: 'acceptOnce' });
  });

  it('rejects a response of the wrong kind with INVALID_INPUT and keeps the prompt open', async () => {
    const { prompts, promptIdOf } = setup();
    const answer = prompts.ask(windowA, hostKey);
    expect(() =>
      prompts.respond(windowA, promptIdOf(), { kind: 'secret', value: 'x', remember: false }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
    prompts.respond(windowA, promptIdOf(), { kind: 'hostKey', decision: 'reject' });
    await expect(answer).resolves.toMatchObject({ decision: 'reject' });
  });

  it('answers NOT_FOUND for an unknown id, an answered one, or one from another window', async () => {
    const { prompts, promptIdOf } = setup();
    const response = { kind: 'hostKey' as const, decision: 'acceptOnce' as const };
    expect(() => prompts.respond(windowA, 'nope', response)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    const answer = prompts.ask(windowA, hostKey);
    expect(() => prompts.respond(windowB, promptIdOf(), response)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    prompts.respond(windowA, promptIdOf(), response);
    await answer;
    expect(() => prompts.respond(windowA, promptIdOf(), response)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });

  it('times out after PROMPT_TIMEOUT_MS with PROMPT_CANCELLED and sends prompt.cancelled', async () => {
    const { events, prompts, promptIdOf } = setup();
    const answer = prompts.ask(windowA, hostKey);
    const settled = expect(answer).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    vi.advanceTimersByTime(PROMPT_TIMEOUT_MS - 1);
    expect(events.of('prompt.cancelled')).toEqual([]);
    vi.advanceTimersByTime(1);
    await settled;
    expect(events.of('prompt.cancelled')).toEqual([
      { to: windowA.id, event: 'prompt.cancelled', payload: { promptId: promptIdOf() } },
    ]);
  });

  it('rejects CANCELLED and sends prompt.cancelled when the signal aborts', async () => {
    const { events, prompts, promptIdOf } = setup();
    const controller = new AbortController();
    const answer = prompts.ask(windowA, hostKey, controller.signal);
    controller.abort();
    await expect(answer).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(events.of('prompt.cancelled')).toEqual([
      { to: windowA.id, event: 'prompt.cancelled', payload: { promptId: promptIdOf() } },
    ]);
  });

  it('rejects at once when the signal is already aborted, without sending a prompt', async () => {
    const { events, prompts } = setup();
    await expect(prompts.ask(windowA, hostKey, AbortSignal.abort())).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(events.sent).toEqual([]);
  });

  it('cancelForOrigin cancels that window’s prompts only', async () => {
    const { prompts, promptIdOf } = setup();
    const a = prompts.ask(windowA, hostKey);
    const b = prompts.ask(windowB, hostKey);
    prompts.cancelForOrigin(windowA);
    await expect(a).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    prompts.respond(windowB, promptIdOf(1), { kind: 'hostKey', decision: 'acceptOnce' });
    await expect(b).resolves.toMatchObject({ decision: 'acceptOnce' });
  });
});

describe('prompt manager: an origin that can ask nobody (WP 5.18 plan §3.2.4, an MCP bridge client)', () => {
  const agent = { id: 'mcp:a1', windowId: null };
  const secret = {
    kind: 'secret' as const,
    connectionId: 'c',
    serverId: null,
    secret: 'dbPassword' as const,
    label: 'Password',
    canRemember: true,
  };
  const keyboard = {
    kind: 'keyboardInteractive' as const,
    connectionId: 'c',
    hop: 0,
    name: '',
    instructions: '',
    prompts: [{ prompt: 'Code', echo: false }],
  };
  const confirm = {
    kind: 'confirm' as const,
    applet: 'database',
    action: 'Run',
    target: 'shop',
    environment: { name: 'Production', tag: 'production' as const },
  };

  it('a prompt for a bridge origin fails at once with its code, and nothing is sent', async () => {
    const { events, prompts } = setup();
    const release = prompts.withoutPrompts(agent);
    await expect(prompts.ask(agent, secret)).rejects.toMatchObject({ code: 'SECRET_UNAVAILABLE' });
    await expect(prompts.ask(agent, keyboard)).rejects.toMatchObject({ code: 'SECRET_UNAVAILABLE' });
    await expect(prompts.ask(agent, hostKey)).rejects.toMatchObject({ code: 'SSH_HOST_KEY_UNKNOWN' });
    await expect(prompts.ask(agent, confirm)).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
      data: { reason: 'needsPrompt' },
    });
    expect(events.sent).toEqual([]);
    release();
  });

  it('each refusal says what to do in the app', async () => {
    const { prompts } = setup();
    prompts.withoutPrompts(agent);
    for (const request of [secret, keyboard, hostKey, confirm]) {
      const error = await prompts.ask(agent, request).catch((e: unknown) => e);
      expect((error as { hint?: string }).hint, request.kind).toBeTruthy();
    }
  });

  it('asks a window as before, and the origin asks again once released', () => {
    vi.useFakeTimers();
    try {
      const { events, prompts } = setup();
      const release = prompts.withoutPrompts(agent);
      void prompts.ask(windowA, hostKey).catch(() => undefined);
      expect(events.of('prompt.request')).toHaveLength(1);
      release();
      void prompts.ask(agent, hostKey).catch(() => undefined);
      expect(events.of('prompt.request')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
