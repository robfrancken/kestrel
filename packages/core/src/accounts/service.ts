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
/** A refresh runs under its own limit, not its first caller's signal (security review of #353). */
const REFRESH_MS = 30_000;

/**
 * Waits for `work`, but stops waiting (CANCELLED) once `signal` fires; the work itself goes on, so a refresh another
 * caller shares, or whose rotated pair must be kept, is never cut short by one caller giving up.
 */
function waitFor<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const cancelled = () => suiteError('CANCELLED', 'The request was cancelled');
  if (signal.aborted) return Promise.reject(cancelled());
  let stop = (): void => undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    stop = () => reject(cancelled());
    signal.addEventListener('abort', stop, { once: true });
  });
  return Promise.race([work, stopped]).finally(() => signal.removeEventListener('abort', stop));
}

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
const notFound = (id: string) => suiteError('NOT_FOUND', `Account ${id} not found`);
const revoked = (host: string) =>
  suiteError('AUTH_FAILED', `${host} no longer accepts this sign-in`, { data: { reason: 'revoked' } });

export function createAccountsService(deps: AccountsDeps): AccountsService {
  const { gate, events, logger } = deps;
  const now = deps.now ?? (() => new Date());
  const vault = createVault(deps);
  const calls = createHostCalls(gate, now);
  const flows = new Map<string, { origin: OriginPort; controller: AbortController }>();
  const refreshing = new Map<string, Promise<void>>();
  /** Sign-outs in progress: a second one waits for the first, and no request or refresh starts meanwhile. */
  const removals = new Map<string, Promise<void>>();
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

  /** Whether signing out revokes the account's token at its host: an OAuth sign-in to GitLab, not a pasted token. */
  const revocable = (account: StoredAccount): boolean =>
    OAUTH_PATHS[account.kind].revoke !== null && account.auth === 'app' && account.clientId !== null;

  /**
   * Revokes `token` at the account's host, best effort, under `sourceId`'s rules (the account's own, or at a
   * replacement the new account's, which has the same host). A failure is logged by its code only.
   */
  async function revokeToken(account: StoredAccount, token: string, sourceId: string): Promise<void> {
    try {
      await calls.postForm(
        sourceId,
        account,
        OAUTH_PATHS[account.kind].revoke!,
        { token, client_id: account.clientId! },
        AbortSignal.timeout(REVOKE_MS),
      );
    } catch (error) {
      logger.warn("Couldn't revoke a sign-in at its host", {
        host: account.host,
        code: toSuiteError(error).code,
      });
    }
  }

  /** The account's access token, or null when it has none or can't be read: a revoke is best effort. */
  const tokenOf = (id: string): Promise<string | null> => vault.token(id, 'accessToken').catch(() => null);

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
    const sameHost = () => vault.all().find((a) => a.kind === input.kind && a.host === input.host);
    const replaced = sameHost();
    const oldToken = replaced !== undefined && revocable(replaced) ? await tokenOf(replaced.id) : null;
    // Another sign-in may have been saved while this one was checked and sealed: one kind per host, checked again
    // just before the write, with nothing awaited between (security review of #353).
    refuseOtherKind(input.kind, input.host);
    const previous = sameHost();
    if (previous) forget(previous.id);
    write();
    registerRules(account);
    // The replaced OAuth sign-in's token is revoked too, best effort, under the new account's rules (same host).
    if (oldToken !== null && previous !== undefined && previous.id === replaced?.id)
      void revokeToken(previous, oldToken, account.id);
    logger.info('Signed in to a code host', { host: account.host, auth: account.auth, memoryOnly });
    events.broadcast('accounts.changed', { accountId: account.id, reason: 'created' });
    return vault.view(account);
  }

  /**
   * Refreshes the access token, single-flight per account (§3.2), under its own time limit: callers wait on it and
   * may stop waiting, but it goes on, so GitLab's rotated pair is always kept (security review of #353). A refused
   * refresh marks the account expired; anything else is only retried later. GitLab rotates the refresh token, so the
   * new pair is kept before any request uses it, and a refused refresh is never tried again (review focus 5).
   */
  function refresh(id: string): Promise<void> {
    const running = refreshing.get(id);
    if (running) return running;
    const run = (async () => {
      if (removals.has(id)) throw notFound(id);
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
        AbortSignal.timeout(REFRESH_MS),
      );
      // Only a refusal expires the account: a 400 or 401 (GitLab's invalid_grant), or a 200 without tokens (GitHub's
      // bad_refresh_token). A 429, a rate-limit or firewall 403, or a 5xx is the host's trouble: tried again later.
      if (result.status !== 200 && result.status !== 400 && result.status !== 401)
        throw hostError(account.host, result, now(), account.kind, [refreshToken]);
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
    // An account being signed out takes no more requests, so nothing rotates its tokens while they are revoked.
    if (removals.has(accountId)) throw notFound(accountId);
    const account = vault.get(accountId);
    if (account.state === 'expired') throw expired(account.host);
    if (expiresSoon(account)) await waitFor(refresh(accountId), signal);
    let sent = '';
    const attempt = async () => {
      sent = (await vault.token(accountId, 'accessToken')) ?? '';
      return calls.send(accountId, account, sent, req, signal);
    };
    let result = await attempt();
    // A write can answer 401 for its own reasons (GitLab's second approve): the token is checked with GET /user before
    // anything is refreshed or expired, and a token that still works makes it a refusal (security review of #358).
    if (result.status === 401 && req.method !== 'GET') {
      const user = { method: 'GET', path: '/user', reason: 'api' } as const;
      const check = await calls.send(accountId, account, sent, user, signal);
      if (check.status === 200)
        throw suiteError('REMOTE_FORBIDDEN', `${account.host} refused this request`, {
          data: { reason: 'permission' },
        });
    }
    if (result.status === 401 && account.auth === 'app') {
      await waitFor(refresh(accountId), signal);
      result = await attempt();
    }
    if (result.status === 401) {
      expire(accountId);
      throw revoked(account.host);
    }
    if (result.status >= 400) throw hostError(account.host, result, now(), account.kind, [sent]);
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
        const { expiresAt, scopes } = await calls.tokenInfo(checkId, { kind, host }, token, signal);
        // A read_api token can't approve, note or set a status (Phase 3 plan §3.3.2).
        if (scopes !== null && !scopes.includes('api'))
          throw suiteError(
            'INVALID_INPUT',
            `This token lacks the api scope, which signing off on ${host} needs`,
          );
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
      const running = removals.get(accountId);
      if (running) return running;
      const account = vault.get(accountId);
      // Nothing to revoke or wait for: forgotten at once.
      if (!revocable(account) && !refreshing.has(accountId)) {
        forget(accountId);
        return Promise.resolve();
      }
      // One sign-out at a time (security review of #353). No request or refresh starts now; one already running
      // finishes first, so the token revoked is the newest, never one a refresh has just replaced.
      const removal = (async () => {
        await refreshing.get(accountId)?.catch(() => undefined);
        const token = revocable(account) ? await tokenOf(accountId) : null;
        if (token !== null) await revokeToken(account, token, accountId);
        forget(accountId);
      })().finally(() => removals.delete(accountId));
      removals.set(accountId, removal);
      return removal;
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
