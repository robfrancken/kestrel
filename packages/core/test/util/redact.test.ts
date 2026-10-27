import { describe, expect, it } from 'vitest';

import { redactSecretShapes } from '#core/util/redact';

// Review Phase 3 plan §3.1.6 (PR 8): text a page wrote (a console line, an error) with anything shaped like a secret
// replaced, since no list of the values exists to replace them by. Shared: sites' request inspector uses it too.

describe('redactSecretShapes', () => {
  it('replaces a bearer or basic credential, and a JWT', () => {
    expect(redactSecretShapes('Authorization: Bearer abc.def-123_456')).toBe(
      'Authorization: Bearer [redacted]',
    );
    expect(redactSecretShapes('sent Basic dXNlcjpwYXNzd29yZA==')).toBe('sent Basic [redacted]');
    expect(redactSecretShapes('token eyJhbGciOi.eyJzdWIiOiIx.c2lnbmF0dXJl done')).toBe(
      'token [redacted] done',
    );
  });

  it('replaces the value of a secret-looking key, as a query pair or a JSON field', () => {
    expect(redactSecretShapes('POST /login?user=ana&password=hunter2&next=/')).toBe(
      'POST /login?user=ana&password=[redacted]&next=/',
    );
    expect(redactSecretShapes('{"api_key": "abc", "name": "shop"}')).toBe(
      '{"api_key": "[redacted]", "name": "shop"}',
    );
  });

  it('replaces a long run of base64 or hex, and leaves ordinary text alone', () => {
    expect(redactSecretShapes(`id ${'a1'.repeat(20)} failed`)).toBe('id [redacted] failed');
    expect(redactSecretShapes('Refund failed: the order 128 has no payment')).toBe(
      'Refund failed: the order 128 has no payment',
    );
    expect(redactSecretShapes('AnExceptionallyLongButOrdinaryFunctionName threw')).toBe(
      'AnExceptionallyLongButOrdinaryFunctionName threw',
    );
  });

  // Security review of #365.
  it('replaces `key: value` and quoted values too, and session cookies by name', () => {
    expect(redactSecretShapes('login failed, password: hunter2 for ana')).toBe(
      'login failed, password: [redacted] for ana',
    );
    expect(redactSecretShapes("sent {password: 'hunter 2', user: 'ana'}")).toBe(
      "sent {password: '[redacted]', user: 'ana'}",
    );
    expect(redactSecretShapes('{"token":"a\\"b", "ok": 1}')).toBe('{"token":"[redacted]", "ok": 1}');
    expect(redactSecretShapes('Cookie: PHPSESSID=9f2c1; laravel_session=abc%3D%3D; theme=dark')).toBe(
      'Cookie: [redacted]; laravel_session=[redacted]; theme=dark',
    );
    expect(redactSecretShapes('set PHPSESSID=9f2c1 and connect.sid=s%3Aabc')).toBe(
      'set PHPSESSID=[redacted] and connect.sid=[redacted]',
    );
    expect(redactSecretShapes('JSESSIONID=1A2B3C')).toBe('JSESSIONID=[redacted]');
  });

  it('leaves words after Bearer, Basic and Token alone, and file paths for being long', () => {
    for (const text of [
      'Invalid token provided',
      'Basic authentication failed',
      'Bearer tokens expired',
      'at /Users/ana/code/shop/node_modules/react-dom/cjs/react-dom.development.js:12:7',
      'webpack-internal:///./node_modules/.pnpm/react-dom@18.3.1/node_modules/react-dom/cjs/react-dom.js',
      'GET /api/v2/orders/128/refunds/2026-10-28/items failed',
    ])
      expect(redactSecretShapes(text), text).toBe(text);
    // A base64 secret with a slash in it is no path.
    expect(redactSecretShapes('key dGhpcyBpcyBhIHNlY3JldA/c2VjcmV0MTIzNDU2Nzg5MA== used')).toBe(
      'key [redacted] used',
    );
  });

  it('takes linear time on a megabyte of hostile text, for every pattern', () => {
    const MB = 1024 * 1024;
    const hostile = [
      'eyJ-',
      'eyJa.',
      'Bearer ',
      'Basic a',
      '"a": "',
      '"password":"\\',
      "'a': '",
      'a=',
      'password=',
      'password: ',
      'a1/',
      'A1+',
      'x',
      '=',
    ];
    for (const unit of hostile) {
      const text = unit.repeat(Math.ceil(MB / unit.length));
      const started = performance.now();
      redactSecretShapes(text);
      expect(performance.now() - started, JSON.stringify(unit)).toBeLessThan(1_000);
    }
  });
});
