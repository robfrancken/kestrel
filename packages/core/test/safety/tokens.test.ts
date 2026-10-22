import { describe, expect, it } from 'vitest';

import { createTokenIssuer, statementsDigest, type TokenBinding } from '#core/runtime/safety/tokens';

// Confirmation tokens (spec 01 §4.5): HMAC-bound to the exact statements, single use, 5-minute expiry.

const binding = (overrides: Partial<TokenBinding> = {}): TokenBinding => ({
  connectionId: 'conn-1',
  sessionKey: 'tab:t1',
  level: 'confirmWrites',
  statementsDigest: statementsDigest(['DELETE FROM t WHERE id = 1']),
  floor: null,
  purpose: 'run',
  paramsDigest: '',
  ...overrides,
});

function clock(start = Date.parse('2026-10-09T10:00:00Z')) {
  let at = start;
  return { now: () => new Date(at), advance: (ms: number) => (at += ms) };
}

describe('statementsDigest', () => {
  it('is a SHA-256 hex digest that depends on how the text splits into statements', () => {
    expect(statementsDigest(['a'])).toMatch(/^[0-9a-f]{64}$/);
    expect(statementsDigest(['ab', 'c'])).not.toBe(statementsDigest(['a', 'bc']));
    expect(statementsDigest(['a'])).toBe(statementsDigest(['a']));
  });
});

describe('createTokenIssuer', () => {
  it('redeems a token once for the binding it was issued for', () => {
    const tokens = createTokenIssuer({ now: clock().now });
    const token = tokens.issue(binding());
    expect(tokens.redeem(token, binding())).toBe(true);
    expect(tokens.redeem(token, binding())).toBe(false);
  });

  it('rejects a token used with another binding, and burns it', () => {
    const tokens = createTokenIssuer({ now: clock().now });
    for (const other of [
      { connectionId: 'conn-2' },
      { sessionKey: 'tab:t2' as const },
      { level: 'confirmAll' as const },
      { statementsDigest: statementsDigest(['DELETE FROM t']) },
      { floor: 'typed' as const },
      // An EXPLAIN ANALYZE confirmation, rolled back, can't run the statement for real (WP 5.9, review of #182).
      { purpose: 'explainAnalyze' as const },
      // WP 5.13: a confirmation for one set of parameter values can't run another.
      { paramsDigest: 'f'.repeat(64) },
    ]) {
      const token = tokens.issue(binding());
      expect(tokens.redeem(token, binding(other))).toBe(false);
      expect(tokens.redeem(token, binding())).toBe(false);
    }
  });

  it('expires after 5 minutes', () => {
    const time = clock();
    const tokens = createTokenIssuer({ now: time.now });
    const fresh = tokens.issue(binding());
    const stale = tokens.issue(binding());
    time.advance(5 * 60 * 1000 - 1);
    expect(tokens.redeem(fresh, binding())).toBe(true);
    time.advance(2);
    expect(tokens.redeem(stale, binding())).toBe(false);
  });

  it('rejects tokens from another issuer, tampered tokens and garbage', () => {
    const now = clock().now;
    const a = createTokenIssuer({ now });
    const b = createTokenIssuer({ now });
    const token = a.issue(binding());
    expect(b.redeem(token, binding())).toBe(false);
    const victim = a.issue(binding());
    const flipped = victim.slice(0, -1) + (victim.endsWith('A') ? 'B' : 'A');
    expect(a.redeem(flipped, binding())).toBe(false);
    expect(a.redeem(victim, binding())).toBe(false);
    // Another spelling of the same signature: the last character's spare bits change, the bytes don't.
    const respelled = a.issue(binding());
    const last = respelled.at(-1) ?? 'A';
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const index = alphabet.indexOf(last);
    expect(a.redeem(respelled.slice(0, -1) + alphabet[index ^ 1], binding())).toBe(false);
    expect(a.redeem(respelled, binding())).toBe(false);
    for (const garbage of ['', 'x', 'a.b.c', '..', token + '.extra'])
      expect(a.redeem(garbage, binding())).toBe(false);
    expect(a.redeem(token, binding())).toBe(true);
  });

  it('never puts the key or the binding in the token', () => {
    const tokens = createTokenIssuer({ now: clock().now });
    const token = tokens.issue(binding());
    expect(token).not.toContain('conn-1');
    expect(token).not.toContain(binding().statementsDigest);
  });
});
