import { createHash } from 'node:crypto';

import { suiteError, type AiProviderKind } from '@suite/contracts';

import type { AiProviderRecord } from '#core/store/types';

// The contexts the user was shown (WP 5.16 plan §3.3.4, approval change 4), kept in memory so `ai.complete` sends
// exactly one of them, once, to where it was shown to go. Each is tied to the window that asked and to its provider's
// kind, normalised base URL and model: a hash that is unknown, used, expired, another window's, or whose provider has
// changed since is `staleContext`. A window keeps at most 8, each for 15 minutes. "Reviewed" is per pair of connection
// (or none) and provider host, from the first context built with `needsReview` that complete accepts.

export const CONTEXT_TTL_MS = 15 * 60 * 1000;
export const CONTEXTS_PER_WINDOW = 8;

export interface StoredContext {
  /** The window that asked: its origin id. */
  origin: string;
  providerId: string;
  providerKind: AiProviderKind;
  baseUrl: string;
  model: string;
  system: string;
  user: string;
  /** The pair counted as reviewed once complete accepts this context; null when it was already. */
  reviewKey: string | null;
}

export interface ContextStore {
  /** Keeps the context and answers its hash. */
  keep(context: StoredContext): string;
  /** Takes the context once: INVALID_INPUT `staleContext` unless it is current, this window's, and its provider unchanged. */
  take(hash: string, origin: string, provider: (id: string) => AiProviderRecord | null): StoredContext;
  reviewed(connectionId: string | null, host: string): boolean;
  reviewKey(connectionId: string | null, host: string): string;
  forgetProvider(providerId: string): void;
  forgetOrigin(origin: string): void;
  forgetAll(): void;
}

const stale = () =>
  suiteError('INVALID_INPUT', 'This context is no longer current: view it again', {
    data: { reason: 'staleContext' },
  });

export function createContextStore(now: () => number = () => Date.now()): ContextStore {
  const contexts = new Map<string, { context: StoredContext; expiresAt: number }>();
  const reviewed = new Set<string>();
  const reviewKey = (connectionId: string | null, host: string): string =>
    JSON.stringify([connectionId, host]);
  const forget = (drop: (context: StoredContext) => boolean): void => {
    for (const [hash, kept] of contexts) if (drop(kept.context)) contexts.delete(hash);
  };

  return {
    keep(context) {
      const { origin, providerId, providerKind, baseUrl, model, system, user } = context;
      const hash = createHash('sha256')
        .update(JSON.stringify({ origin, providerId, providerKind, baseUrl, model, system, user }))
        .digest('hex');
      contexts.delete(hash);
      const mine = [...contexts].filter(([, kept]) => kept.context.origin === origin);
      // Maps keep insertion order: the window's first is its oldest.
      for (const [oldest] of mine.slice(0, Math.max(0, mine.length - CONTEXTS_PER_WINDOW + 1)))
        contexts.delete(oldest);
      contexts.set(hash, { context, expiresAt: now() + CONTEXT_TTL_MS });
      return hash;
    },
    take(hash, origin, provider) {
      const kept = contexts.get(hash);
      if (!kept || kept.context.origin !== origin) throw stale();
      contexts.delete(hash);
      const { context } = kept;
      const current = provider(context.providerId);
      if (
        kept.expiresAt <= now() ||
        !current ||
        current.kind !== context.providerKind ||
        current.baseUrl !== context.baseUrl ||
        current.model !== context.model
      )
        throw stale();
      if (context.reviewKey !== null) reviewed.add(context.reviewKey);
      return context;
    },
    reviewed: (connectionId, host) => reviewed.has(reviewKey(connectionId, host)),
    reviewKey,
    forgetProvider: (providerId) => forget((context) => context.providerId === providerId),
    forgetOrigin: (origin) => forget((context) => context.origin === origin),
    forgetAll: () => contexts.clear(),
  };
}
