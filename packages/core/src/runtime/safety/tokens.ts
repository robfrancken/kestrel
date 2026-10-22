import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

import type { Rung, SafeModeLevel } from '@suite/contracts';

import type { ConfirmationPurpose, InternalSessionKey } from '#core/services';

// Confirmation tokens (spec 01 §4.5): an HMAC-SHA256 under a random per-process key over a nonce, the expiry and
// what the confirmation was for. A token is only ever issued and redeemed in memory, so nothing persists the key.

const TOKEN_TTL_MS = 5 * 60 * 1000;

/** What a token is bound to. */
export interface TokenBinding {
  connectionId: string;
  sessionKey: InternalSessionKey;
  level: SafeModeLevel;
  /** `statementsDigest` of the exact statements confirmed. */
  statementsDigest: string;
  /** The team floor's rung for these statements, if one applied: a changed floor voids the token. */
  floor: Rung | null;
  /** What the statements were confirmed for: an EXPLAIN ANALYZE's token can't run them. */
  purpose: ConfirmationPurpose;
  /** SHA-256 of the parameter values the statements were confirmed with (WP 5.13); '' without any. */
  paramsDigest: string;
}

/** SHA-256 of the statements, each length-prefixed so that how the text splits matters. */
export function statementsDigest(statements: readonly string[]): string {
  const hash = createHash('sha256');
  for (const sql of statements) hash.update(`${Buffer.byteLength(sql)}:`).update(sql);
  return hash.digest('hex');
}

export interface TokenIssuer {
  issue(binding: TokenBinding): string;
  /** True once for a live token issued for this binding; the token is spent whatever the answer. */
  redeem(token: string, binding: TokenBinding): boolean;
}

export function createTokenIssuer(deps: { now?: () => Date } = {}): TokenIssuer {
  const now = deps.now ?? (() => new Date());
  const key = randomBytes(32);
  /** Nonces issued and not yet spent, with their expiry. */
  const live = new Map<string, number>();

  const mac = (nonce: string, expiresAt: number, b: TokenBinding): Buffer =>
    createHmac('sha256', key)
      .update(
        [
          nonce,
          expiresAt,
          b.connectionId,
          b.sessionKey,
          b.level,
          b.statementsDigest,
          b.floor ?? '',
          b.purpose,
          b.paramsDigest,
        ].join('\u0000'),
      )
      .digest();

  const prune = (at: number): void => {
    for (const [nonce, expiresAt] of live) if (expiresAt <= at) live.delete(nonce);
  };

  return {
    issue(binding) {
      const at = now().getTime();
      prune(at);
      const nonce = randomBytes(16).toString('base64url');
      const expiresAt = at + TOKEN_TTL_MS;
      live.set(nonce, expiresAt);
      return `${nonce}.${expiresAt}.${mac(nonce, expiresAt, binding).toString('base64url')}`;
    },

    redeem(token, binding) {
      const parts = token.split('.');
      if (parts.length !== 3) return false;
      const [nonce = '', expiry = '', signature = ''] = parts;
      const expiresAt = live.get(nonce);
      if (expiresAt === undefined) return false;
      live.delete(nonce);
      if (String(expiresAt) !== expiry || expiresAt <= now().getTime()) return false;
      const expected = mac(nonce, expiresAt, binding);
      const given = Buffer.from(signature, 'base64url');
      // Only the exact encoding counts: base64url decoding ignores the last character's spare bits, so other
      // spellings of the same signature would otherwise pass.
      if (given.toString('base64url') !== signature) return false;
      return given.length === expected.length && timingSafeEqual(given, expected);
    },
  };
}
