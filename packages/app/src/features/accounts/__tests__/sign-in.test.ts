import { suiteError, toSuiteError, type Account, type CoreEvents, type DeviceFlow } from '@suite/contracts';
import { flushPromises } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import type { CoreClient } from '#app/shell/types';
import { expiryOf, isExpired, revokeUrl } from '../composables/labels';
import { createSignIn, memoryOnlyByDefault, normalizeHost, refusalKey } from '../composables/sign-in';
import { testLine } from '../composables/test';

// The sign-in dialog's steps (review design §3.2, §4.1): each state accounts.signIn.changed reports, a cancel when
// the dialog closes, the client ID the core asks for, the token path, and the confirmation before a host's account is
// replaced. The core here is a fake: the flow's events are emitted by hand.

type Changed = CoreEvents['accounts.signIn.changed'];

const FLOW: DeviceFlow = {
  flowId: 'flow-1',
  userCode: 'WDJB-MJHT',
  verificationUri: 'https://github.com/login/device',
  expiresAt: '2026-10-21T10:15:00.000Z',
  intervalSeconds: 5,
};

const account = (overrides: Partial<Account> = {}): Account => ({
  id: 'acc-1',
  kind: 'github',
  host: 'github.com',
  login: 'ana',
  name: 'Ana Lima',
  auth: 'app',
  state: 'ok',
  refreshExpiresAt: '2027-04-21T10:00:00.000Z',
  tokenExpiresAt: null,
  memoryOnly: false,
  ...overrides,
});

function setup(options: { saved?: Account[]; confirm?: boolean; start?: () => Promise<DeviceFlow> } = {}) {
  const listeners = new Set<(event: Changed) => void>();
  const saved = options.saved ?? [];
  const created = account({ id: 'acc-new' });
  const core = {
    on: (name: string, listener: (event: Changed) => void) => {
      if (name === 'accounts.signIn.changed') listeners.add(listener);
      return () => listeners.delete(listener);
    },
    accounts: {
      list: vi.fn(() => Promise.resolve([...saved, created])),
      signIn: {
        start: vi.fn(options.start ?? (() => Promise.resolve(FLOW))),
        cancel: vi.fn(() => Promise.resolve(null)),
      },
      addToken: vi.fn(() => Promise.resolve(created)),
    },
  };
  const confirm = vi.fn(() => Promise.resolve(options.confirm ?? true));
  const signIn = createSignIn({
    core: core as unknown as CoreClient,
    dialogs: { confirm },
    t: (key, params) => (params ? `${key} ${JSON.stringify(params)}` : key),
    accounts: () => saved,
  });
  const emit = (event: Changed): void => {
    for (const listener of listeners) listener(event);
  };
  return { core, confirm, signIn, emit, created, listeners };
}

const start = { kind: 'github' as const, host: 'github.com', clientId: null, memoryOnly: false };

describe('the device flow', () => {
  it('shows the code once the core starts the flow, and keeps it while the core waits', async () => {
    const { core, signIn, emit } = setup();
    await signIn.startDeviceFlow({ ...start, memoryOnly: true });
    expect(core.accounts.signIn.start).toHaveBeenCalledWith({
      kind: 'github',
      host: 'github.com',
      memoryOnly: true,
    });
    expect(signIn.step.value).toEqual({ kind: 'code', flow: FLOW, slowDown: false });
    emit({ flowId: FLOW.flowId, state: 'waiting' });
    expect(signIn.step.value).toEqual({ kind: 'code', flow: FLOW, slowDown: false });
  });

  it('passes the client ID the user typed', async () => {
    const { core, signIn } = setup();
    await signIn.startDeviceFlow({
      kind: 'github',
      host: 'github.acme.internal',
      clientId: 'Iv1.acme',
      memoryOnly: false,
    });
    expect(core.accounts.signIn.start).toHaveBeenCalledWith({
      kind: 'github',
      host: 'github.acme.internal',
      clientId: 'Iv1.acme',
      memoryOnly: false,
    });
  });

  it('notes when GitHub asks to slow down, still showing the code', async () => {
    const { signIn, emit } = setup();
    await signIn.startDeviceFlow(start);
    emit({ flowId: FLOW.flowId, state: 'slowDown' });
    expect(signIn.step.value).toEqual({ kind: 'code', flow: FLOW, slowDown: true });
  });

  it('ends signed in with the saved account', async () => {
    const { signIn, emit, created } = setup();
    await signIn.startDeviceFlow(start);
    emit({ flowId: FLOW.flowId, state: 'done', accountId: created.id });
    await flushPromises();
    expect(signIn.step.value).toEqual({ kind: 'done', account: created });
  });

  it('says when the user declined, or the code ran out', async () => {
    for (const state of ['denied', 'expired'] as const) {
      const { signIn, emit } = setup();
      await signIn.startDeviceFlow(start);
      emit({ flowId: FLOW.flowId, state });
      expect(signIn.step.value).toEqual({ kind: state });
    }
  });

  it('shows why a failed flow failed, and a generic reason when the core gave none', async () => {
    const error = {
      code: 'CONNECTION_TIMEOUT',
      message: 'github.com took too long',
      retryable: true,
    } as const;
    const first = setup();
    await first.signIn.startDeviceFlow(start);
    first.emit({ flowId: FLOW.flowId, state: 'failed', error });
    expect(first.signIn.step.value).toEqual({ kind: 'failed', error });

    const second = setup();
    await second.signIn.startDeviceFlow(start);
    second.emit({ flowId: FLOW.flowId, state: 'failed' });
    expect(second.signIn.step.value).toMatchObject({
      kind: 'failed',
      error: { code: 'INTERNAL', message: 'accounts.signIn.failedUnknown' },
    });
  });

  it('ignores another flow’s events', async () => {
    const { signIn, emit } = setup();
    await signIn.startDeviceFlow(start);
    emit({ flowId: 'flow-other', state: 'denied' });
    expect(signIn.step.value.kind).toBe('code');
  });

  it('applies an event that arrived before the flow’s start answered', async () => {
    let emitEarly: ((event: Changed) => void) | null = null;
    const ctx = setup({
      start: () => {
        emitEarly?.({ flowId: FLOW.flowId, state: 'denied' });
        return Promise.resolve(FLOW);
      },
    });
    emitEarly = ctx.emit;
    await ctx.signIn.startDeviceFlow(start);
    expect(ctx.signIn.step.value).toEqual({ kind: 'denied' });
  });

  it('goes back to the form to try again', async () => {
    const { signIn, emit } = setup();
    await signIn.startDeviceFlow(start);
    emit({ flowId: FLOW.flowId, state: 'expired' });
    signIn.retry();
    expect(signIn.step.value).toEqual({ kind: 'form' });
  });

  it('asks for a client ID when the core has no App to sign in with on the host', async () => {
    const { signIn } = setup({
      start: () =>
        Promise.reject(
          suiteError('INVALID_INPUT', 'Enter the client ID', { data: { reason: 'clientIdRequired' } }),
        ),
    });
    await signIn.startDeviceFlow(start);
    expect(signIn.step.value).toEqual({ kind: 'form' });
    expect(signIn.clientIdNeeded.value).toBe(true);
    expect(signIn.error.value).toMatchObject({ code: 'INVALID_INPUT', message: 'Enter the client ID' });
  });

  it('keeps the form for any other refusal, without asking for a client ID', async () => {
    const { signIn } = setup({
      start: () => Promise.reject(suiteError('EGRESS_DENIED', 'blocked')),
    });
    await signIn.startDeviceFlow(start);
    expect(signIn.clientIdNeeded.value).toBe(false);
    expect(signIn.error.value?.code).toBe('EGRESS_DENIED');
  });
});

describe('closing the dialog', () => {
  it('cancels a flow still waiting for the code, and ignores what comes after', async () => {
    const { core, signIn, emit, listeners } = setup();
    await signIn.startDeviceFlow(start);
    signIn.close();
    expect(core.accounts.signIn.cancel).toHaveBeenCalledWith({ flowId: FLOW.flowId });
    expect(listeners.size).toBe(0);
    emit({ flowId: FLOW.flowId, state: 'done', accountId: 'acc-new' });
    expect(signIn.step.value.kind).toBe('code');
  });

  it('swallows NOT_FOUND from a flow that ended meanwhile', async () => {
    const { core, signIn } = setup();
    core.accounts.signIn.cancel.mockImplementation(() =>
      Promise.reject(suiteError('NOT_FOUND', 'Sign-in flow-1 not found')),
    );
    await signIn.startDeviceFlow(start);
    signIn.close();
    await flushPromises();
    expect(core.accounts.signIn.cancel).toHaveBeenCalledOnce();
  });

  it('cancels a flow that starts after the dialog closed', async () => {
    let answer: (flow: DeviceFlow) => void = () => undefined;
    const { core, signIn } = setup({ start: () => new Promise((resolve) => (answer = resolve)) });
    const started = signIn.startDeviceFlow(start);
    await flushPromises();
    signIn.close();
    answer(FLOW);
    await started;
    expect(core.accounts.signIn.cancel).toHaveBeenCalledWith({ flowId: FLOW.flowId });
  });

  it('cancels nothing once the flow has ended', async () => {
    const { core, signIn, emit } = setup();
    await signIn.startDeviceFlow(start);
    emit({ flowId: FLOW.flowId, state: 'denied' });
    signIn.close();
    expect(core.accounts.signIn.cancel).not.toHaveBeenCalled();
  });
});

describe('a personal access token', () => {
  it('is handed to the core and ends signed in', async () => {
    const { core, signIn, created } = setup();
    await signIn.addToken({ kind: 'github', host: 'github.com', token: 'ghp_example', memoryOnly: true });
    expect(core.accounts.addToken).toHaveBeenCalledWith({
      kind: 'github',
      host: 'github.com',
      token: 'ghp_example',
      memoryOnly: true,
    });
    expect(signIn.step.value).toEqual({ kind: 'done', account: created });
  });

  it('stays on the form with the refusal when GitHub refuses it', async () => {
    const { core, signIn } = setup();
    core.accounts.addToken.mockImplementation(() =>
      Promise.reject(suiteError('AUTH_FAILED', 'Bad credentials', { data: { reason: 'revoked' } })),
    );
    await signIn.addToken({ kind: 'github', host: 'github.com', token: 'bad', memoryOnly: false });
    expect(signIn.step.value).toEqual({ kind: 'form' });
    expect(signIn.error.value).toMatchObject({ code: 'AUTH_FAILED', message: 'Bad credentials' });
  });
});

describe('replacing a host’s account', () => {
  it('asks first, and does nothing when the user keeps the old one', async () => {
    const { core, confirm, signIn } = setup({ saved: [account()], confirm: false });
    await signIn.startDeviceFlow(start);
    await signIn.addToken({ kind: 'github', host: 'github.com', token: 'ghp_example', memoryOnly: false });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'accounts.replace.title {"host":"github.com"}',
        message: 'accounts.replace.message {"host":"github.com","login":"ana"}',
      }),
    );
    expect(core.accounts.signIn.start).not.toHaveBeenCalled();
    expect(core.accounts.addToken).not.toHaveBeenCalled();
    expect(signIn.step.value).toEqual({ kind: 'form' });
  });

  it('goes ahead once the user agrees', async () => {
    const { core, signIn } = setup({ saved: [account()], confirm: true });
    await signIn.startDeviceFlow(start);
    expect(core.accounts.signIn.start).toHaveBeenCalledOnce();
  });

  it('asks nothing when the host’s account is of another kind: the core refuses that one', async () => {
    const { confirm, core, signIn } = setup({ saved: [account()] });
    await signIn.startDeviceFlow({ ...start, kind: 'gitlab' });
    expect(confirm).not.toHaveBeenCalled();
    expect(core.accounts.signIn.start).toHaveBeenCalledWith(expect.objectContaining({ kind: 'gitlab' }));
  });

  it('asks nothing for a host without an account', async () => {
    const { confirm, signIn } = setup({ saved: [account()] });
    await signIn.startDeviceFlow({ ...start, host: 'github.acme.internal', clientId: 'Iv1.acme' });
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe('GitLab (review Phase 3 plan §3.3)', () => {
  it('starts GitLab’s device grant and hands a GitLab token to the core', async () => {
    const { core, signIn } = setup();
    await signIn.startDeviceFlow({ kind: 'gitlab', host: 'gitlab.com', clientId: null, memoryOnly: false });
    expect(core.accounts.signIn.start).toHaveBeenCalledWith({
      kind: 'gitlab',
      host: 'gitlab.com',
      memoryOnly: false,
    });
    await signIn.addToken({ kind: 'gitlab', host: 'gitlab.acme.dev', token: 'glpat-x', memoryOnly: false });
    expect(core.accounts.addToken).toHaveBeenCalledWith({
      kind: 'gitlab',
      host: 'gitlab.acme.dev',
      token: 'glpat-x',
      memoryOnly: false,
    });
  });

  it('words the refusals of a host another kind signs in to, and of a bot’s token', async () => {
    for (const [reason, key] of [
      ['hostKindTaken', 'accounts.signIn.refused.hostKindTaken'],
      ['botToken', 'accounts.signIn.refused.botToken'],
    ] as const) {
      const { core, signIn } = setup();
      core.accounts.addToken.mockImplementation(() =>
        Promise.reject(suiteError('INVALID_INPUT', 'core words', { data: { reason } })),
      );
      await signIn.addToken({ kind: 'gitlab', host: 'gitlab.com', token: 'glbot-x', memoryOnly: false });
      expect(refusalKey(signIn.error.value!)).toBe(key);
    }
    expect(refusalKey(toSuiteError(suiteError('AUTH_FAILED', 'Bad credentials')))).toBeNull();
  });

  it('says a pasted token expired, from its own expiry, and when it will', () => {
    const now = new Date('2026-10-28T10:00:00.000Z');
    const pasted = account({ kind: 'gitlab', host: 'gitlab.com', auth: 'token', refreshExpiresAt: null });
    expect(expiryOf({ ...pasted, tokenExpiresAt: '2026-12-01T00:00:00.000Z' }, now)).toEqual({
      key: 'accounts.expiry.tokenUntil',
      date: '2026-12-01T00:00:00.000Z',
    });
    const lapsed = { ...pasted, tokenExpiresAt: '2026-10-01T00:00:00.000Z' };
    expect(expiryOf(lapsed, now)).toEqual({
      key: 'accounts.expiry.tokenExpired',
      date: '2026-10-01T00:00:00.000Z',
    });
    expect(isExpired(lapsed, now)).toBe(true);
    expect(isExpired(pasted, now)).toBe(false);
    expect(isExpired(account({ state: 'expired' }), now)).toBe(true);
  });

  it('links to where GitLab revokes an application or a token', () => {
    expect(revokeUrl({ kind: 'gitlab', host: 'gitlab.com', auth: 'app' })).toBe(
      'https://gitlab.com/-/user_settings/applications',
    );
    expect(revokeUrl({ kind: 'gitlab', host: 'gitlab.acme.dev', auth: 'token' })).toBe(
      'https://gitlab.acme.dev/-/user_settings/personal_access_tokens',
    );
  });

  it('leaves out the requests left when the host doesn’t say them (no RateLimit headers)', () => {
    const resetAt = '2026-10-28T11:00:00.000Z';
    expect(testLine({ ok: true, login: 'ana', remaining: 4_998, resetAt })).toMatchObject({
      key: 'accounts.testOk',
    });
    expect(testLine({ ok: true, login: 'ana', remaining: 0, resetAt })).toEqual({
      key: 'accounts.testOkNoLimit',
      params: { login: 'ana' },
    });
  });
});

describe('helpers', () => {
  it('normalises a typed host and refuses what isn’t one', () => {
    expect(normalizeHost('  GitHub.Acme.Internal ')).toBe('github.acme.internal');
    expect(normalizeHost('https://acme.ghe.com/')).toBe('acme.ghe.com');
    for (const bad of [
      '',
      'localhost',
      '127.0.0.1',
      'http://github.acme.internal',
      'github.com/acme',
      'a b.com',
    ])
      expect(normalizeHost(bad), bad).toBeNull();
  });

  it('pre-ticks memory-only sign-in where secrets can’t be kept safely', () => {
    expect(
      memoryOnlyByDefault({ secretStorage: { available: true, backend: 'keychain', weak: false } }),
    ).toBe(false);
    expect(
      memoryOnlyByDefault({ secretStorage: { available: true, backend: 'basic_text', weak: true } }),
    ).toBe(true);
    expect(memoryOnlyByDefault({ secretStorage: { available: false, backend: 'none', weak: false } })).toBe(
      true,
    );
  });

  it('words each account’s expiry', () => {
    expect(expiryOf(account())).toEqual({ key: 'accounts.expiry.until', date: '2027-04-21T10:00:00.000Z' });
    expect(expiryOf(account({ auth: 'token', refreshExpiresAt: null }))).toEqual({
      key: 'accounts.expiry.tokenUnknown',
    });
    expect(expiryOf(account({ memoryOnly: true }))).toEqual({ key: 'accounts.expiry.memoryOnly' });
    expect(expiryOf(account({ state: 'expired' }))).toEqual({ key: 'accounts.expiry.expired' });
  });

  it('links to where the host revokes the sign-in', () => {
    expect(revokeUrl({ kind: 'github', host: 'github.com', auth: 'app' })).toBe(
      'https://github.com/settings/apps/authorizations',
    );
    expect(revokeUrl({ kind: 'github', host: 'github.acme.internal', auth: 'token' })).toBe(
      'https://github.acme.internal/settings/tokens',
    );
  });
});
