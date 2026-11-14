import { isSuiteError, suiteError, type ConnectionConfig } from '@suite/contracts';

import type { Sealed } from '#core/runtime/sealed';
import type { Logger, OriginPort } from '#core/services';
import { entraTenant } from './azure-entra';
import { clampExpiry } from './expiry';

// Cloud sign-in tokens (WP 5.19 §3.5, approval change 4): one provider per runtime, and one per `connections.test`, so
// testing a draft never reuses or forgets the open connection's token. A token is reused while it has more than its
// margin left (a third of its life, at most 5 minutes), and only for the connection, host, port, user and identity it
// was minted for: any edit to them mints anew. Concurrent callers share one mint. `watch` mints the next token before
// twice the margin, so the token in hand still serves while it runs and a new tab or a reconnect never waits on the CLI.
// A refresh is never shared with a caller: a failed one is logged by its reason only, and a call that needs a new token
// mints its own, with its own prompts and errors (review of #514, 5). Tokens stay sealed: the provider never sees one
// in the clear.

export type TokenKind = 'awsRdsIam' | 'azureEntra' | 'awsRedshiftIam';

const TOKEN_KINDS: ReadonlySet<string> = new Set<TokenKind>(['awsRdsIam', 'azureEntra', 'awsRedshiftIam']);

/**
 * Whether the sign-in mints a token the core sends as the password. Google Cloud SQL IAM (B10) doesn't: its Cloud SQL
 * Auth Proxy signs in itself, so no token passes through the core.
 */
export const mintsToken = (auth: { kind: string } | null | undefined): auth is { kind: TokenKind } =>
  auth !== null && auth !== undefined && TOKEN_KINDS.has(auth.kind);

/**
 * What the driver is told of a token (driver-api's `cloudToken`): that `password` is a short-lived cloud token, sent
 * over TLS only. A Redshift password from the AWS CLI is one, as an RDS IAM token is.
 */
export const driverCloudToken = (kind: TokenKind): 'awsRdsIam' | 'azureEntra' =>
  kind === 'azureEntra' ? 'azureEntra' : 'awsRdsIam';

/**
 * A minted token, sealed, and when it stops working (epoch ms). `user`: the database user it signs in as, when the
 * sign-in names one itself (Redshift's `IAM:alice`); else the connection's.
 */
export interface MintedToken {
  value: Sealed;
  expiresAt: number;
  user?: string;
}

export interface CloudToken extends MintedToken {
  kind: TokenKind;
}

export interface MintContext {
  /** The window that asked, for a tool's approval; null for a background refresh with no window. */
  origin: OriginPort | null;
  signal: AbortSignal;
}

/** Mints a token for `config`'s sign-in; it seals the value itself. */
export type TokenMinter = (config: ConnectionConfig, ctx: MintContext) => Promise<MintedToken>;

export interface TokenDeps {
  /** A minter per kind; a kind without one is UNSUPPORTED. */
  mint: Partial<Record<TokenKind, TokenMinter>>;
  logger: Logger;
  now?: () => number;
  setTimer?: (run: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

export interface TokenProvider {
  token(config: ConnectionConfig, ctx: MintContext): Promise<CloudToken>;
  /** Drops the connection's token (after an AUTH_FAILED), so the next call mints. */
  invalidate(connectionId: string): void;
  /** Refreshes the connection's token before it expires, while the runtime is open; returns the stop. */
  watch(connectionId: string, config: ConnectionConfig): () => void;
  /** Drops the token, the timer and the watch (the runtime's shutdown). */
  forget(connectionId: string): void;
}

const MARGIN_MAX_MS = 5 * 60 * 1000;
/** The soonest a refresh runs after it's set, so a short token can't spin the CLI (review of #514, 4). */
const REFRESH_MIN_MS = 30_000;

interface Cached {
  key: string;
  token: CloudToken;
  mintedAt: number;
}

/** How long before expiry a token stops being handed out. */
const marginOf = ({ token, mintedAt }: Cached): number =>
  Math.min(MARGIN_MAX_MS, (token.expiresAt - mintedAt) / 3);

/** The sign-in's kind, or UNSUPPORTED for a connection without a token sign-in. */
function kindOf(config: ConnectionConfig): TokenKind {
  const auth = config.auth;
  if (mintsToken(auth)) return auth.kind;
  throw suiteError('UNSUPPORTED', 'This connection doesn’t sign in with a cloud token', {
    data: { reason: 'auth' },
  });
}

/** What a token is for: the connection and every field that names the endpoint or the identity. */
function keyOf(config: ConnectionConfig): string {
  const auth = config.auth;
  const identity =
    auth?.kind === 'awsRdsIam'
      ? [auth.profile, auth.region, auth.accessKeyId]
      : auth?.kind === 'azureEntra'
        ? [entraTenant(auth.tenantId), auth.clientId?.trim().toLowerCase() ?? null, auth.method]
        : auth?.kind === 'awsRedshiftIam'
          ? [
              auth.target.kind,
              auth.target.kind === 'cluster' ? auth.target.clusterId : auth.target.workgroup,
              // Its credentials are for this database (`--db-name`).
              config.database,
              auth.profile,
              auth.region,
              auth.accessKeyId,
            ]
          : [];
  return JSON.stringify([
    config.id,
    auth?.kind ?? null,
    config.engine,
    config.host,
    config.port,
    config.user,
    ...identity,
  ]);
}

const cancelled = () => suiteError('CANCELLED', 'Signing in was cancelled.');

/** `promise`, or CANCELLED as soon as `signal` aborts; the work behind it carries on. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(cancelled());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(cancelled());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export function createTokenProvider(deps: TokenDeps): TokenProvider {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? setTimeout;
  const clearTimer = deps.clearTimer ?? clearTimeout;
  const cache = new Map<string, Cached>();
  /** Mints in flight, by key; each has its own signal, aborted only by `forget`. */
  const flights = new Map<
    string,
    { promise: Promise<CloudToken>; controller: AbortController; id: string }
  >();
  const watches = new Map<
    string,
    { config: ConnectionConfig; timer: ReturnType<typeof setTimeout> | null }
  >();

  const fresh = (cached: Cached | undefined, key: string): cached is Cached =>
    cached !== undefined && cached.key === key && cached.token.expiresAt - now() > marginOf(cached);

  /** One mint, cached when it lands (unless forgotten meanwhile). Async, so even a synchronous throw rejects. */
  const mintOnce = async (
    config: ConnectionConfig,
    origin: OriginPort | null,
    controller: AbortController,
  ) => {
    const kind = kindOf(config);
    const minter = deps.mint[kind];
    if (!minter)
      throw suiteError('UNSUPPORTED', 'This version can’t sign in this way yet', {
        data: { reason: 'auth' },
      });
    const key = keyOf(config);
    const mintedAt = now();
    const minted = await minter(config, { origin, signal: controller.signal });
    // Whatever the minter claims, a token lasts at most 24 hours here (review of #514, 4).
    const token: CloudToken = {
      kind,
      value: minted.value,
      expiresAt: clampExpiry(minted.expiresAt, now()),
      ...(minted.user === undefined ? {} : { user: minted.user }),
    };
    if (!controller.signal.aborted) {
      cache.set(config.id, { key, token, mintedAt });
      schedule(config.id);
    }
    return token;
  };

  /** A caller's mint: concurrent callers for one key share it. */
  const mint = (config: ConnectionConfig, origin: OriginPort | null): Promise<CloudToken> => {
    let key: string;
    try {
      key = keyOf(config);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    const running = flights.get(key);
    if (running) return running.promise;
    const controller = new AbortController();
    const promise = mintOnce(config, origin, controller).finally(() => {
      if (flights.get(key)?.promise === promise) flights.delete(key);
    });
    flights.set(key, { promise, controller, id: config.id });
    return promise;
  };

  /** Background refreshes in flight, by connection: `forget` aborts them. */
  const refreshing = new Map<string, AbortController>();

  /** Sets the watched connection's refresh for its token's expiry minus twice the margin, 30 s at the soonest. */
  const schedule = (connectionId: string): void => {
    const watch = watches.get(connectionId);
    const cached = cache.get(connectionId);
    if (!watch || !cached) return;
    if (watch.timer !== null) clearTimer(watch.timer);
    const delay = Math.max(REFRESH_MIN_MS, cached.token.expiresAt - 2 * marginOf(cached) - now());
    watch.timer = setTimer(() => {
      watch.timer = null;
      const controller = new AbortController();
      refreshing.set(connectionId, controller);
      mintOnce(watch.config, null, controller)
        .catch((error: unknown) => {
          // Its reason only: the message and detail are the tool's words.
          const data = isSuiteError(error) ? (error.data as { reason?: unknown } | undefined) : undefined;
          const reason =
            typeof data?.reason === 'string' ? data.reason : isSuiteError(error) ? error.code : 'unknown';
          deps.logger.warn('A cloud sign-in token couldn’t be refreshed', { reason });
        })
        .finally(() => {
          if (refreshing.get(connectionId) === controller) refreshing.delete(connectionId);
        });
    }, delay);
  };

  return {
    async token(config, ctx) {
      const cached = cache.get(config.id);
      if (fresh(cached, keyOf(config))) return cached.token;
      return untilAborted(mint(config, ctx.origin), ctx.signal);
    },
    invalidate(connectionId) {
      cache.delete(connectionId);
    },
    watch(connectionId, config) {
      const previous = watches.get(connectionId);
      if (previous?.timer) clearTimer(previous.timer);
      const entry: { config: ConnectionConfig; timer: ReturnType<typeof setTimeout> | null } = {
        config,
        timer: null,
      };
      watches.set(connectionId, entry);
      schedule(connectionId);
      return () => {
        if (watches.get(connectionId) !== entry) return;
        if (entry.timer !== null) clearTimer(entry.timer);
        watches.delete(connectionId);
      };
    },
    forget(connectionId) {
      const watch = watches.get(connectionId);
      if (watch?.timer) clearTimer(watch.timer);
      watches.delete(connectionId);
      cache.delete(connectionId);
      refreshing.get(connectionId)?.abort();
      refreshing.delete(connectionId);
      for (const [key, flight] of flights)
        if (flight.id === connectionId) {
          flight.controller.abort();
          flights.delete(key);
        }
    },
  };
}
