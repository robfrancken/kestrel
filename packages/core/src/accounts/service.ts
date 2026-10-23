import {
  DEFAULT_ACCOUNT_HOST,
  suiteError,
  toSuiteError,
  type Account,
  type AccountKind,
  type DeviceFlow,
} from '@suite/contracts';
import type { EgressGate } from '@suite/egress';
import { v7 as uuidv7 } from 'uuid';

import { oneOffGrant } from '../egress/owners';
import type { EventBus, Logger, OriginPort } from '../services';
import type { StoredAccount } from '../store/types';
import type { AccountResponse, AccountsApi } from './api';
import { startDeviceFlow } from './device-flow';
import { accountOwner, createHostCalls, str } from './host-calls';
import { defaultClientId, hostEndpoints } from './hosts';
import { hostError, rateLimitOf } from './http';
import { createVault, type Tokens, type VaultDeps } from './vault';

// Review design §3.2 and §3.13 (decision RV2): code-host sign-ins for the whole suite. The device flow and token
// refresh run in the core, so a token is born where it is stored and used: main only encrypts and decrypts it. Tokens
// are decrypted for the one request that needs them and never reach the renderer, a log line, an error or an event.

export interface AccountsDeps extends VaultDeps {
  gate: EgressGate;
  events: EventBus;
  logger: Logger;
  now?: () => Date;
  /** Waits between device-flow polls; tests make it instant. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface AccountsService extends AccountsApi {
  list(): Account[];
  /** The GitHub App client ID an App sign-in used (not a secret); null for a token. NOT_FOUND for an unknown id. */
  appClientId(accountId: string): string | null;
  startSignIn(
    params: { kind: AccountKind; host?: string; clientId?: string; memoryOnly?: boolean },
    origin: OriginPort,
  ): Promise<DeviceFlow>;
  /** NOT_FOUND for a flow that ended, and for any window but the one that started it. */
  cancelSignIn(flowId: string, origin: OriginPort): void;
  addToken(params: {
    kind: AccountKind;
    host?: string;
    token: string;
    memoryOnly?: boolean;
  }): Promise<Account>;
  test(
    accountId: string,
    signal: AbortSignal,
  ): Promise<{ login: string; rateLimit: AccountResponse['rateLimit'] }>;
  remove(accountId: string): void;
  /** A window went away: its sign-ins in progress end. */
  releaseOrigin(origin: OriginPort): void;
  close(): void;
}

/** Refresh this long before the access token expires (§3.2). */
const REFRESH_AHEAD_MS = 5 * 60_000;
/** Validating a pasted token takes at most this long. */
const TOKEN_CHECK_MS = 60_000;

const defaultSleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(suiteError('CANCELLED', 'The sign-in was cancelled'));
      },
      { once: true },
    );
  });

const expired = (host: string) =>
  suiteError('AUTH_FAILED', `The sign-in to ${host} has expired`, { data: { reason: 'expired' } });
const revoked = (host: string) =>
  suiteError('AUTH_FAILED', `${host} no longer accepts this sign-in`, { data: { reason: 'revoked' } });

export function createAccountsService(deps: AccountsDeps): AccountsService {
  const { gate, events, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const vault = createVault(deps);
  const calls = createHostCalls(gate, now);
  const flows = new Map<string, { origin: OriginPort; controller: AbortController }>();
  const refreshing = new Map<string, Promise<void>>();
  const removedListeners = new Set<(accountId: string) => void>();

  const registerRules = (a: StoredAccount) =>
    gate.allowFor(accountOwner(a.id), hostEndpoints(a.host).rules, { applet: 'core', reason: 'api' });
  // Saved accounts keep their rules for as long as they exist (§3.12).
  for (const account of deps.store.accounts.list()) registerRules(account);

  /** Ends a sign-in in progress at once: its poll stops at the next wait, and its rules go with it. */
  const stopFlow = (flowId: string): void => {
    flows.get(flowId)?.controller.abort();
    flows.delete(flowId);
  };

  function expire(id: string): void {
    if (vault.expire(id)) events.broadcast('accounts.changed', { accountId: id, reason: 'expired' });
  }

  function forget(id: string): void {
    vault.remove(id);
    gate.revokeOwner(accountOwner(id));
    events.broadcast('accounts.changed', { accountId: id, reason: 'removed' });
    for (const listener of removedListeners) listener(id);
  }

  /** Saves a new sign-in, replacing the one for the same kind and host (§3.2: one account per host). */
  async function save(
    input: Pick<StoredAccount, 'kind' | 'host' | 'login' | 'name' | 'auth' | 'clientId'>,
    tokens: Tokens,
    memoryOnly: boolean,
  ): Promise<Account> {
    const account: StoredAccount = {
      id: uuidv7(),
      ...input,
      accessExpiresAt: tokens.accessExpiresAt,
      refreshExpiresAt: tokens.refreshExpiresAt,
      state: 'ok',
      createdAt: now().toISOString(),
    };
    const write = await vault.prepare(account, tokens, memoryOnly);
    const previous = vault.all().find((a) => a.kind === input.kind && a.host === input.host);
    if (previous) forget(previous.id);
    write();
    registerRules(account);
    logger.info('Signed in to a code host', { host: account.host, auth: account.auth, memoryOnly });
    events.broadcast('accounts.changed', { accountId: account.id, reason: 'created' });
    return vault.view(account);
  }

  /**
   * Refreshes the access token, single-flight per account (§3.2). A refused refresh (a 4xx, or an answer without
   * tokens) marks the account expired; a host error (5xx) is only retried later.
   */
  function refresh(id: string, signal: AbortSignal): Promise<void> {
    const running = refreshing.get(id);
    if (running) return running;
    const run = (async () => {
      const account = vault.get(id);
      const refreshToken = await vault.token(id, 'refreshToken');
      if (refreshToken === null || account.clientId === null) {
        expire(id);
        throw expired(account.host);
      }
      const result = await calls.postForm(
        id,
        account.host,
        '/login/oauth/access_token',
        { client_id: account.clientId, grant_type: 'refresh_token', refresh_token: refreshToken },
        signal,
      );
      if (result.status >= 500) throw hostError(account.host, result, now());
      const tokens = result.status === 200 ? calls.tokensFrom(result.body) : null;
      if (tokens === null) {
        expire(id);
        throw expired(account.host);
      }
      await vault.keep(id, tokens);
    })().finally(() => refreshing.delete(id));
    refreshing.set(id, run);
    return run;
  }

  const expiresSoon = (a: StoredAccount): boolean =>
    a.auth === 'app' &&
    a.accessExpiresAt !== null &&
    Date.parse(a.accessExpiresAt) - now().getTime() < REFRESH_AHEAD_MS;

  const request: AccountsApi['request'] = async (accountId, req, signal) => {
    const account = vault.get(accountId);
    if (account.state === 'expired') throw expired(account.host);
    if (expiresSoon(account)) await refresh(accountId, signal);
    const attempt = async () =>
      calls.send(accountId, account.host, (await vault.token(accountId, 'accessToken')) ?? '', req, signal);
    let result = await attempt();
    if (result.status === 401 && account.auth === 'app') {
      await refresh(accountId, signal);
      result = await attempt();
    }
    if (result.status === 401) {
      expire(accountId);
      throw revoked(account.host);
    }
    if (result.status >= 400) throw hostError(account.host, result, now());
    return {
      status: result.status,
      etag: result.headers.get('etag'),
      body: result.body,
      rateLimit: rateLimitOf(result.headers, now()),
    };
  };

  return {
    list: () => vault.all().map((a) => vault.view(a)),
    appClientId: (accountId) => vault.get(accountId).clientId,

    forHost: (kind, host) => {
      const found = vault.all().find((a) => a.kind === kind && a.host === host);
      return found ? vault.view(found) : null;
    },

    request,

    onRemoved(listener) {
      removedListeners.add(listener);
      return () => {
        removedListeners.delete(listener);
      };
    },

    async startSignIn({ kind, host = DEFAULT_ACCOUNT_HOST, clientId, memoryOnly = false }, origin) {
      const client = clientId ?? defaultClientId(host);
      if (client === '')
        throw suiteError(
          'INVALID_INPUT',
          `Enter the client ID of the GitHub App your organisation uses on ${host}`,
          {
            data: { reason: 'clientIdRequired' },
          },
        );
      const flowId = uuidv7();
      // A sign-in in progress has no account yet: its rules are the flow's own, and end with it.
      const grant = oneOffGrant(gate, accountOwner(flowId), 'core');
      grant.allow(hostEndpoints(host).rules, 'signIn');
      const flow = { origin, controller: new AbortController() };
      const end = () => {
        flows.delete(flowId);
        grant.end();
      };
      // Registered before the first request, so a window that closes or cancels while the host answers stops it.
      flows.set(flowId, flow);
      try {
        const started = await startDeviceFlow(
          {
            calls,
            logger,
            now,
            sleep: deps.sleep ?? defaultSleep,
            emit: (state, extra = {}) =>
              events.toOrigin(origin, 'accounts.signIn.changed', {
                flowId,
                state,
                ...(extra.accountId === undefined ? {} : { accountId: extra.accountId }),
                ...(extra.error === undefined ? {} : { error: toSuiteError(extra.error) }),
              }),
            save: async (who, tokens) =>
              (await save({ kind, host, ...who, auth: 'app', clientId: client }, tokens, memoryOnly)).id,
          },
          { flowId, host, clientId: client, signal: flow.controller.signal },
          end,
        );
        return started;
      } catch (error) {
        end();
        throw error;
      }
    },

    cancelSignIn(flowId, origin) {
      if (flows.get(flowId)?.origin !== origin) throw suiteError('NOT_FOUND', `Sign-in ${flowId} not found`);
      stopFlow(flowId);
    },

    async addToken({ kind, host = DEFAULT_ACCOUNT_HOST, token, memoryOnly = false }) {
      const checkId = uuidv7();
      const grant = oneOffGrant(gate, accountOwner(checkId), 'core');
      grant.allow(hostEndpoints(host).rules, 'api');
      try {
        const who = await calls.whoAmI(checkId, host, token, AbortSignal.timeout(TOKEN_CHECK_MS));
        return await save(
          { kind, host, ...who, auth: 'token', clientId: null },
          { accessToken: token, refreshToken: null, accessExpiresAt: null, refreshExpiresAt: null },
          memoryOnly,
        );
      } finally {
        grant.end();
      }
    },

    async test(accountId, signal) {
      const result = await request(accountId, { method: 'GET', path: '/user', reason: 'api' }, signal);
      const login = str((result.body as { login?: unknown } | null)?.login) ?? vault.get(accountId).login;
      return { login, rateLimit: result.rateLimit };
    },

    remove(accountId) {
      vault.get(accountId);
      forget(accountId);
    },

    releaseOrigin(origin) {
      for (const [flowId, flow] of flows) if (flow.origin === origin) stopFlow(flowId);
    },

    close() {
      for (const flowId of [...flows.keys()]) stopFlow(flowId);
      vault.clear();
    },
  };
}
