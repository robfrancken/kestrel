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

  // WP 5.19 plan §6 PR 2: an RDS IAM token (a presigned URL) quoted by a cloud tool's error line.
  it('replaces the X-Amz signature, security token and credential of a presigned URL', () => {
    expect(
      redactSecretShapes(
        'h:5432/?Action=connect&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20261102&X-Amz-Date=20261102T101010Z' +
          '&X-Amz-Security-Token=IQoJb3JpZ2lu&X-Amz-Signature=0123abcd',
      ),
    ).toBe(
      'h:5432/?Action=connect&X-Amz-Credential=[redacted]&X-Amz-Date=20261102T101010Z' +
        '&X-Amz-Security-Token=[redacted]&X-Amz-Signature=[redacted]',
    );
  });

  it('replaces the value of a secret-looking key, as a query pair or a JSON field', () => {
    expect(redactSecretShapes('POST /login?user=ana&password=hunter2&next=/')).toBe(
      'POST /login?user=ana&password=[redacted]&next=/',
    );
    expect(redactSecretShapes('{"api_key": "abc", "name": "shop"}')).toBe(
      '{"api_key": "[redacted]", "name": "shop"}',
    );
    // MySQL quotes its column names with backticks (Laravel's QueryException).
    expect(redactSecretShapes("update `users` set `password` = 'hunter2' where `id` = 5")).toBe(
      "update `users` set `password` = '[redacted]' where `id` = 5",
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

  // Security review of #405: a password in a URL, and an AWS secret access key with a slash in it.
  it('replaces the password in a URL, keeping the scheme, the user and the host', () => {
    expect(redactSecretShapes('connect mysql://root:hunter2@db.internal:3306/shop failed')).toBe(
      'connect mysql://root:[redacted]@db.internal:3306/shop failed',
    );
    expect(redactSecretShapes('REDIS_URL redis://:s3cret@cache:6379/0')).toBe(
      'REDIS_URL redis://:[redacted]@cache:6379/0',
    );
    // An @ in the password, or in the user, is still not the host.
    expect(redactSecretShapes('postgresql://app:p@ss:word@10.0.0.5/app?sslmode=require')).toBe(
      'postgresql://app:[redacted]@10.0.0.5/app?sslmode=require',
    );
    expect(redactSecretShapes('smtp://mail@shop.test:hunter22@smtp.example.com:587')).toBe(
      'smtp://mail@shop.test:[redacted]@smtp.example.com:587',
    );
    for (const text of [
      'https://shop.test:8443/login?next=ana@shop.test',
      'cloned https://ana@github.com/shop/app.git',
      'ssh://git@github.com:22/shop/app.git',
      'http://[::1]:8080/health',
      'https://shop.test/a:b@c',
    ])
      expect(redactSecretShapes(text), text).toBe(text);
  });

  it('replaces an AWS secret access key, slashes and all', () => {
    // 40 characters of base64, no part long enough to look opaque by itself.
    const key = 'Zk8qT3vRm2/pXw9Ls+Hd4B/n7Yc1Ue6Ja0G/t5Fo';
    expect(redactSecretShapes(`aws configure set aws_secret_access_key ${key}`)).toBe(
      'aws configure set aws_secret_access_key [redacted]',
    );
    expect(redactSecretShapes(`signing with ${key}.`)).toBe('signing with [redacted].');
    // A path of 40 characters without both cases, or of another length, stays.
    for (const text of [
      'cd var/www/shop/releases/20261028/storage12',
      'at app/Http/Controllers/Api/V2/OrdersCtrl.php:42',
    ])
      expect(redactSecretShapes(text), text).toBe(text);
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
      'a://',
      'a://b:',
      'a://b@',
      'a://b:c@',
      'a.',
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
