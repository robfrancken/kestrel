import {
  defaultAccountHost,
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
import { OAUTH_PATHS, startDeviceFlow } from './device-flow';
import { accountOwner, createHostCalls, str } from './host-calls';
import { defaultClientId, hostEndpoints } from './hosts';
import { hostError, rateLimitOf } from './http';
import { createVault, type Tokens, type VaultDeps } from './vault';

// Review design §3.2 and §3.13 (decision RV2): code-host sign-ins for the whole suite. The device flow and token
// refresh run in the core, so a token is born where it is stored and used: main only encrypts and decrypts it. Tokens
// are decrypted for the one request that needs them and never reach the renderer, a log line, an error or an event.
// Review Phase 3 plan §3.3 (PR 2): GitLab accounts too, through its device authorization grant or a token, one kind per
// host; GitLab rotates the refresh token on each refresh, and an OAuth token is revoked at GitLab at sign-out.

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
  /** Signs out: revokes an OAuth token at GitLab first (best effort), then forgets the account and its rules. */
  remove(accountId: string): Promise<void>;
  /** A window went away: its sign-ins in progress end. */
  releaseOrigin(origin: OriginPort): void;
  close(): void;
}

/** Refresh this long before the access token expires (§3.2). */
const REFRESH_AHEAD_MS = 5 * 60_000;
/** Validating a pasted token takes at most this long. */
const TOKEN_CHECK_MS = 60_000;
/** Revoking a token at sign-out waits at most this long: the sign-out happens either way. */
const REVOKE_MS = 10_000;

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
    gate.allowFor(accountOwner(a.id), hostEndpoints(a.host, a.kind).rules, { applet: 'core', reason: 'api' });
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

  /**
   * One kind per host (Phase 3 plan §3.3.3), so a repository's host names one account whatever its kind: a host another
   * kind signs in to is refused before anything is sent.
   */
  function refuseOtherKind(kind: AccountKind, host: string): void {
    if (vault.all().some((a) => a.host === host && a.kind !== kind))
      throw suiteError('INVALID_INPUT', `${host} is signed in to as another kind of code host`, {
        data: { reason: 'hostKindTaken' },
      });
  }

  /**
   * At sign-out: an OAuth token is revoked at the host (GitLab's), best effort, while the account's rule still stands.
   * Null when there is nothing to revoke: a pasted token, which the user may use elsewhere, or a GitHub sign-in.
   */
  function revoke(account: StoredAccount): Promise<void> | null {
    const path = OAUTH_PATHS[account.kind].revoke;
    const clientId = account.clientId;
    if (path === null || account.auth !== 'app' || clientId === null) return null;
    return (async () => {
      const token = await vault.token(account.id, 'accessToken');
      if (token !== null)
        await calls.postForm(
          account.id,
          account,
          path,
          { token, client_id: clientId },
          AbortSignal.timeout(REVOKE_MS),
        );
    })().catch((error: unknown) => {
      logger.warn("Couldn't revoke a sign-in at its host", {
        host: account.host,
        code: toSuiteError(error).code,
      });
    });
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
   * tokens) marks the account expired; a host error (5xx) is only retried later. GitLab rotates the refresh token, so
   * the new pair is kept before any request uses it, and a refused refresh is never tried again (review focus 5).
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
        account,
        OAUTH_PATHS[account.kind].token,
        { client_id: account.clientId, grant_type: 'refresh_token', refresh_token: refreshToken },
        signal,
      );
      if (result.status >= 500) throw hostError(account.host, result, now(), account.kind);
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
      calls.send(accountId, account, (await vault.token(accountId, 'accessToken')) ?? '', req, signal);
    let result = await attempt();
    if (result.status === 401 && account.auth === 'app') {
      await refresh(accountId, signal);
      result = await attempt();
    }
    if (result.status === 401) {
      expire(accountId);
      throw revoked(account.host);
    }
    if (result.status >= 400) throw hostError(account.host, result, now(), account.kind);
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

    async startSignIn({ kind, host = defaultAccountHost(kind), clientId, memoryOnly = false }, origin) {
      refuseOtherKind(kind, host);
      const client = clientId ?? defaultClientId(host, kind);
      if (client === '')
        throw suiteError(
          'INVALID_INPUT',
          kind === 'gitlab'
            ? `Enter the application ID of the OAuth application your organisation uses on ${host}`
            : `Enter the client ID of the GitHub App your organisation uses on ${host}`,
          { data: { reason: 'clientIdRequired' } },
        );
      const flowId = uuidv7();
      // A sign-in in progress has no account yet: its rules are the flow's own, and end with it.
      const grant = oneOffGrant(gate, accountOwner(flowId), 'core');
      grant.allow(hostEndpoints(host, kind).rules, 'signIn');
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
          { flowId, kind, host, clientId: client, signal: flow.controller.signal },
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

    async addToken({ kind, host = defaultAccountHost(kind), token, memoryOnly = false }) {
      refuseOtherKind(kind, host);
      const checkId = uuidv7();
      const grant = oneOffGrant(gate, accountOwner(checkId), 'core');
      grant.allow(hostEndpoints(host, kind).rules, 'api');
      try {
        const signal = AbortSignal.timeout(TOKEN_CHECK_MS);
        const { login, name, bot } = await calls.whoAmI(checkId, { kind, host }, token, signal);
        // A GitLab project or group access token acts as a bot, whose approval never counts (Phase 3 plan §3.3.2).
        if (bot)
          throw suiteError(
            'INVALID_INPUT',
            `This token belongs to a bot on ${host}: use a personal access token`,
            {
              data: { reason: 'botToken' },
            },
          );
        const expiresAt = await calls.tokenExpiry(checkId, { kind, host }, token, signal);
        return await save(
          { kind, host, login, name, auth: 'token', clientId: null },
          { accessToken: token, refreshToken: null, accessExpiresAt: expiresAt, refreshExpiresAt: null },
          memoryOnly,
        );
      } finally {
        grant.end();
      }
    },

    async test(accountId, signal) {
      const result = await request(accountId, { method: 'GET', path: '/user', reason: 'api' }, signal);
      const answer = result.body as { login?: unknown; username?: unknown } | null;
      const login = str(answer?.login ?? answer?.username) ?? vault.get(accountId).login;
      return { login, rateLimit: result.rateLimit };
    },

    remove(accountId) {
      const revoking = revoke(vault.get(accountId));
      // Nothing to revoke: forgotten at once.
      if (revoking === null) {
        forget(accountId);
        return Promise.resolve();
      }
      return revoking.then(() => forget(accountId));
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
