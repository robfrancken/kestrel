import { DEFAULT_ACCOUNT_HOST, suiteError, type SignInState } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import {
  MOCK_LOGIN,
  SIGN_IN_MS,
  accountById,
  mockAccounts,
  newAccount,
  saveAccount,
} from '../runtime/accounts';
import { defineMockHandlers } from '../runtime/define';
import type { MockState } from '../runtime/state';

// accounts.* (review design §3.2, §3.6) in the mock. The device flow is approved SIGN_IN_MS after it starts, as if
// the user had typed the code; client ID `Iv1.denied` is denied and `Iv1.expired` runs out instead. A token that
// starts with `bad` is refused like a revoked one.

interface Flow {
  origin: OriginPort;
  timers: ReturnType<typeof setTimeout>[];
}

const flowStores = new WeakMap<MockState, Map<string, Flow>>();

/** The flows in progress; a window's flows end when it disconnects, and all of them when the mock closes. */
function flows(mock: MockState): Map<string, Flow> {
  let store = flowStores.get(mock);
  if (!store) {
    const created = new Map<string, Flow>();
    store = created;
    flowStores.set(mock, created);
    const end = (id: string) => {
      for (const timer of created.get(id)?.timers ?? []) clearTimeout(timer);
      created.delete(id);
    };
    mock.lifecycle.released.push((origin) => {
      for (const [id, flow] of created) if (flow.origin === origin) end(id);
    });
    mock.lifecycle.closed.push(() => {
      for (const id of [...created.keys()]) end(id);
    });
  }
  return store;
}

function outcome(clientId: string | undefined): SignInState {
  if (clientId === 'Iv1.denied') return 'denied';
  if (clientId === 'Iv1.expired') return 'expired';
  return 'done';
}

function endFlow(mock: MockState, flowId: string): void {
  const flow = flows(mock).get(flowId);
  for (const timer of flow?.timers ?? []) clearTimeout(timer);
  flows(mock).delete(flowId);
}

export default defineMockHandlers({
  'accounts.list': (_params, { mock }) =>
    [...mockAccounts(mock).values()].map((account) => structuredClone(account)),

  'accounts.signIn.start': ({ kind, host = DEFAULT_ACCOUNT_HOST, clientId, memoryOnly = false }, ctx) => {
    const { mock } = ctx;
    const flowId = mock.runtimeId('flow');
    const result = outcome(clientId);
    const flow: Flow = { origin: ctx.origin, timers: [] };
    flows(mock).set(flowId, flow);
    flow.timers.push(setTimeout(() => ctx.emit('accounts.signIn.changed', { flowId, state: 'waiting' }), 0));
    flow.timers.push(
      setTimeout(() => {
        endFlow(mock, flowId);
        if (result !== 'done') return ctx.emit('accounts.signIn.changed', { flowId, state: result });
        const account = newAccount(mock, { kind, host, auth: 'app', memoryOnly });
        saveAccount(mock, account);
        ctx.emit('accounts.signIn.changed', { flowId, state: 'done', accountId: account.id });
      }, SIGN_IN_MS),
    );
    return {
      flowId,
      userCode: 'WDJB-MJHT',
      verificationUri: `https://${host}/login/device`,
      expiresAt: new Date(mock.now().getTime() + 15 * 60_000).toISOString(),
      intervalSeconds: 5,
    };
  },

  'accounts.signIn.cancel': ({ flowId }, { mock, origin }) => {
    if (flows(mock).get(flowId)?.origin !== origin)
      throw suiteError('NOT_FOUND', `Sign-in ${flowId} not found`);
    endFlow(mock, flowId);
  },

  'accounts.addToken': ({ kind, host = DEFAULT_ACCOUNT_HOST, token, memoryOnly = false }, { mock }) => {
    if (token.startsWith('bad'))
      throw suiteError('AUTH_FAILED', 'Bad credentials', {
        data: { reason: 'revoked' },
        detail: 'Bad credentials',
      });
    const account = newAccount(mock, { kind, host, auth: 'token', memoryOnly });
    saveAccount(mock, account);
    return structuredClone(account);
  },

  'accounts.test': ({ accountId }, { mock }) => {
    accountById(mock, accountId);
    const resetAt = new Date(mock.now().getTime() + 3_600_000).toISOString();
    return { login: MOCK_LOGIN.login, rateLimit: { remaining: 4_998, resetAt } };
  },

  'accounts.remove': ({ accountId }, { mock }) => {
    accountById(mock, accountId);
    mockAccounts(mock).delete(accountId);
    mock.events.broadcast('accounts.changed', { accountId, reason: 'removed' });
  },
});
