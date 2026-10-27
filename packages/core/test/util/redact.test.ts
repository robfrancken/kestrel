import { describe, expect, it } from 'vitest';

import { redactSecretShapes } from '#core/util/redact';

// Review Phase 3 plan §3.1.6 (PR 8): text a page wrote (a console line, an error) with anything shaped like a secret
// replaced, since no list of the values exists to replace them by. Shared: sites' request inspector uses it too.

describe('redactSecretShapes', () => {
  it('replaces a bearer or basic credential, and a JWT', () => {
    expect(redactSecretShapes('Authorization: Bearer abc.def-123_456')).toBe(
      'Authorization: Bearer [redacted]',
    );
    expect(redactSecretShapes('sent basic dXNlcjpwYXNzd29yZA==')).toBe('sent basic [redacted]');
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
});
