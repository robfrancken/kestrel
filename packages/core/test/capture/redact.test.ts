import { CAPTURE_REDACTED } from '@suite/contracts';
import type { RouterRecord } from '@suite/egress';
import { describe, expect, it } from 'vitest';

import type { SpoolLine } from '#core/capture/php/line';
import { appPart, envSecrets, httpPart, redactBinding, redactLogContext } from '#core/capture/redact';
import { redactSecretShapes } from '#core/util/redact';

// Capture and snapshot design §5.1: one redactor, in the core, before anything is stored, exported or shown. Headers
// that carry credentials, and any secret-looking header, query field, form field or JSON key, read [redacted]; free
// text loses its secret shapes; a binding that looks like a secret is redacted and marks its query altered; the site's
// own `.env` secrets are replaced wherever they appear. A multipart file keeps only its name, file name, type and size.

const SITE_SECRET = 'site-app-key-DISTINCT-0042';
const secrets = [SITE_SECRET];
const enc = (text: string) => new TextEncoder().encode(text);

const routerRecord = (patch: Partial<RouterRecord> = {}): RouterRecord => ({
  requestId: 'r_0193a8f0c1d27abc8def0123456789ab',
  siteId: 'site-1',
  host: 'shop.localhost',
  secure: false,
  via: 'router',
  visitor: null,
  method: 'POST',
  path: '/login',
  query: 'next=/home&api_token=tok-123456&_token=csrf-abcdef',
  startedAt: Date.parse('2026-10-28T10:00:00.000Z'),
  upstreamMs: 3,
  ms: 5,
  request: {
    headers: [
      ['Host', 'shop.localhost'],
      ['Cookie', 'laravel_session=abc'],
      ['Authorization', 'Bearer abc.def.ghi'],
      ['X-Api-Key', 'key-123456'],
      ['Accept', 'text/html'],
    ],
    body: {
      type: 'application/json',
      encoding: null,
      bytes: 80,
      kept: enc(
        JSON.stringify({ email: 'a@example.com', password: 'hunter2-hunter2', nested: { secret: 'x-1234' } }),
      ),
      truncated: false,
    },
  },
  response: {
    status: 302,
    headers: [
      ['Set-Cookie', 'laravel_session=def; HttpOnly'],
      ['Location', '/home'],
      ['X-Request-Id', 'r_0193a8f0c1d27abc8def0123456789ab'],
    ],
    body: {
      type: 'text/html',
      encoding: null,
      bytes: 40,
      kept: enc(`<p>key ${SITE_SECRET}</p>`),
      truncated: false,
    },
  },
  asset: false,
  upgrade: false,
  complete: true,
  bodyTruncated: false,
  dropped: null,
  ...patch,
});

describe('redactSecretShapes', () => {
  it('redacts bearer tokens, JWTs, secret-looking key=value pairs and long hex or base64 runs, and keeps the rest', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl';
    const text = [
      'Authorization: Bearer abc123def',
      `token ${jwt}`,
      'password=hunter2 user=ada',
      '"api_key":"k-998877"',
      `hash ${'a1'.repeat(20)}`,
      `blob ${'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0MjQy'}`,
      'order 42 shipped',
    ].join('\n');

    const out = redactSecretShapes(text);

    for (const secret of [
      'abc123def',
      jwt,
      'hunter2',
      'k-998877',
      'a1'.repeat(20),
      'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo0MjQy',
    ])
      expect(out).not.toContain(secret);
    expect(out).toContain('user=ada');
    expect(out).toContain('order 42 shipped');
  });
});

describe('httpPart', () => {
  it('redacts credential and secret-looking headers, query fields, _token and JSON keys, and the site’s own secrets', () => {
    const part = httpPart(routerRecord(), secrets);

    const headers = new Map(part.request.headers.map(([name, value]) => [name.toLowerCase(), value]));
    expect(headers.get('cookie')).toBe(CAPTURE_REDACTED);
    expect(headers.get('authorization')).toBe(CAPTURE_REDACTED);
    expect(headers.get('x-api-key')).toBe(CAPTURE_REDACTED);
    expect(headers.get('accept')).toBe('text/html');
    expect(part.response!.headers.find(([name]) => name === 'Set-Cookie')?.[1]).toBe(CAPTURE_REDACTED);
    expect(part.query).toEqual([
      { key: 'next', value: '/home' },
      { key: 'api_token', value: CAPTURE_REDACTED },
      { key: '_token', value: CAPTURE_REDACTED },
    ]);
    const body = JSON.parse(part.request.body!.text!) as Record<string, unknown>;
    expect(body).toEqual({
      email: 'a@example.com',
      password: CAPTURE_REDACTED,
      nested: { secret: CAPTURE_REDACTED },
    });
    expect(part.response!.body!.text).toBe(`<p>key ${CAPTURE_REDACTED}</p>`);
    expect(JSON.stringify(part)).not.toContain(SITE_SECRET);
    expect(part).toMatchObject({ status: 302, startedAt: '2026-10-28T10:00:00.000Z', via: 'router' });
  });

  it('keeps a multipart file as its name, file name, type and size, and a form’s fields redacted by key', () => {
    const boundary = 'XyZ';
    const multipart = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="title"',
      '',
      'Holiday',
      `--${boundary}`,
      'Content-Disposition: form-data; name="photo"; filename="beach.jpg"',
      'Content-Type: image/jpeg',
      '',
      'JPEGDATA-DISTINCT',
      `--${boundary}--`,
      '',
    ].join('\r\n');
    const part = httpPart(
      routerRecord({
        request: {
          headers: [['Content-Type', `multipart/form-data; boundary=${boundary}`]],
          body: {
            type: 'multipart/form-data',
            encoding: null,
            bytes: 200,
            kept: enc(multipart),
            truncated: false,
          },
        },
      }),
      secrets,
    );
    expect(part.request.body!.text).not.toContain('JPEGDATA-DISTINCT');
    expect(JSON.parse(part.request.body!.text!)).toEqual([
      { name: 'title', value: 'Holiday' },
      { name: 'photo', file: 'beach.jpg', type: 'image/jpeg', size: 17 },
    ]);

    const form = httpPart(
      routerRecord({
        request: {
          headers: [],
          body: {
            type: 'application/x-www-form-urlencoded',
            encoding: null,
            bytes: 40,
            kept: enc('email=a%40b.c&password=pw-123456&_token=t'),
            truncated: false,
          },
        },
      }),
      secrets,
    );
    expect(form.request.body!.text).toBe(
      `email=a%40b.c&password=${encodeURIComponent(CAPTURE_REDACTED)}&_token=${encodeURIComponent(CAPTURE_REDACTED)}`,
    );
  });

  it('maps a status past 599 to none, and keeps no text of a body it didn’t keep', () => {
    const part = httpPart(
      routerRecord({
        response: {
          status: 999,
          headers: [],
          body: { type: 'image/png', encoding: null, bytes: 2048, kept: null, truncated: false },
        },
      }),
      secrets,
    );
    expect(part.status).toBeNull();
    expect(part.response!.body).toEqual({ type: 'image/png', bytes: 2048, text: null, truncated: false });
  });
});

describe('the app side', () => {
  it('redacts a binding that looks like a secret and marks its query altered, leaving others alone', () => {
    expect(redactBinding('$2y$10$abcdefghijklmnopqrstuuJ6p1yQe9f1H1rjN8o5Z0b2xGk4pAq2a')).toBe(
      CAPTURE_REDACTED,
    );
    expect(redactBinding('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl')).toBe(CAPTURE_REDACTED);
    expect(redactBinding('ada@example.com')).toBe('ada@example.com');
    expect(redactBinding(42)).toBe(42);
  });

  it('redacts log context by key when it parses, and by shape when it was cut', () => {
    expect(JSON.parse(redactLogContext('{"user":1,"password":"pw-1","token":"t-2"}', []))).toEqual({
      user: 1,
      password: CAPTURE_REDACTED,
      token: CAPTURE_REDACTED,
    });
    const cut = redactLogContext('{"user":1,"password":"pw-123456","note":"see', []);
    expect(cut).not.toContain('pw-123456');
    expect(cut).toContain('"user":1');
  });

  it('builds the app part redacted, with a status past 599 as none and a start time that parses', () => {
    const line: SpoolLine = {
      v: 1,
      requestId: 'r_0193a8f0c1d27abc8def0123456789ab',
      shared: false,
      method: 'POST',
      path: '/login',
      startedAt: '2026-10-28T10:00:00.001Z',
      ms: 4,
      memoryPeakBytes: 1024,
      status: 700,
      route: { name: 'login', uri: 'login' },
      queries: [
        {
          sql: `select * from users where key = '${SITE_SECRET}'`,
          bindings: ['$2y$10$abcdefghijklmnopqrstuuJ6p1yQe9f1H1rjN8o5Z0b2xGk4pAq2a', 7],
          timeMs: 1.5,
          connection: 'mysql',
        },
      ],
      logs: [
        {
          level: 'info',
          message: 'login password=hunter22',
          context: '{"token":"t-1"}',
          channel: 'stack',
          at: '2026-10-28T10:00:00.002Z',
        },
      ],
      exceptions: [],
      mail: [],
      jobs: [],
      truncated: { queries: false, logs: false, exceptions: false, mail: false, jobs: false },
    } as unknown as SpoolLine;

    const part = appPart(line, secrets)!;

    expect(part.status).toBeNull();
    expect(part.queries[0]).toMatchObject({ bindings: [CAPTURE_REDACTED, 7], altered: true });
    expect(JSON.stringify(part)).not.toContain(SITE_SECRET);
    expect(part.logs[0]!.message).not.toContain('hunter22');
    expect(JSON.parse(part.logs[0]!.context!)).toEqual({ token: CAPTURE_REDACTED });
    expect(appPart({ ...line, startedAt: 'not a date' }, secrets)).toBeNull();
  });
});

/** Runs `work` and answers how long it took, in ms. */
const timed = (work: () => unknown): number => {
  const start = performance.now();
  work();
  return performance.now() - start;
};
const MB = 1024 * 1024;

describe('the review of #366', () => {
  it('redacts Laravel’s password_confirmation, as a form and as JSON, and in free text', () => {
    const fields = {
      name: 'Ada',
      email: 'ada@example.com',
      password: 'hunter2-hunter2',
      password_confirmation: 'hunter2-hunter2',
      _token: 'csrf-123456',
    };
    const form = new URLSearchParams(fields).toString();
    for (const [type, text] of [
      ['application/x-www-form-urlencoded', form],
      ['application/json', JSON.stringify(fields)],
    ] as const) {
      const part = httpPart(
        routerRecord({
          request: {
            headers: [],
            body: { type, encoding: null, bytes: text.length, kept: enc(text), truncated: false },
          },
        }),
        [],
      );
      expect(part.request.body!.text, type).not.toContain('hunter2');
      expect(part.request.body!.text, type).toContain('Ada');
    }
    expect(redactSecretShapes('password_confirmation=hunter22 name=ada')).toBe(
      `password_confirmation=${CAPTURE_REDACTED} name=ada`,
    );
  });

  it('reads the site’s .env secrets line by line, never placeholders or short values, in linear time', () => {
    expect(
      envSecrets(
        [
          'APP_KEY=base64:abcdefghijklmnop',
          'MAIL_PASSWORD=null',
          'REDIS_PASSWORD=',
          'DB_PASSWORD="true"',
          'API_SECRET=abc',
          'export STRIPE_SECRET=sk_live_123456',
          'APP_NAME=shop',
        ].join('\n'),
      ).sort(),
    ).toEqual(['base64:abcdefghijklmnop', 'sk_live_123456']);
    expect(timed(() => envSecrets('\n'.repeat(MB)))).toBeLessThan(500);
    expect(timed(() => envSecrets(' '.repeat(MB)))).toBeLessThan(500);
  });

  it('marks a query altered when its SQL changed, keeps at most 100 query fields, and cuts each field back to its cap', () => {
    const line = {
      v: 1,
      requestId: 'r_0193a8f0c1d27abc8def0123456789ab',
      shared: false,
      method: 'GET',
      path: '/',
      startedAt: '2026-10-28T10:00:00.000Z',
      ms: 1,
      memoryPeakBytes: 1,
      status: 200,
      route: null,
      queries: [{ sql: `select '${SITE_SECRET}'`, bindings: [null, true], timeMs: 1, connection: 'mysql' }],
      logs: [],
      exceptions: [],
      mail: [],
      jobs: [],
      truncated: { queries: false, logs: false, exceptions: false, mail: false, jobs: false },
    } as unknown as SpoolLine;
    expect(appPart(line, secrets)!.queries[0]).toMatchObject({ bindings: [null, true], altered: true });

    const many = Array.from({ length: 120 }, (_, n) => `col${n}=x`).join('&');
    expect(httpPart(routerRecord({ query: many }), []).query).toHaveLength(100);
    const grown = 'password=x '.repeat(372);
    const header = httpPart(routerRecord({ request: { headers: [['X-Note', grown]], body: null } }), [])
      .request.headers[0]![1];
    expect(Buffer.byteLength(header)).toBeLessThanOrEqual(4096);
  });

  it('redacts a reset-password token in a path, keeps a hex file name, and stays linear on a megabyte', () => {
    const hex = 'ab12'.repeat(16);
    expect(redactSecretShapes(`/reset-password/${hex}`)).not.toContain(hex);
    expect(redactSecretShapes(`/storage/app/${'5f2b9c7e'.repeat(4)}.jpg`)).toContain('5f2b9c7e'.repeat(4));
    expect(redactSecretShapes('Basic authentication failed')).toBe('Basic authentication failed');
    expect(redactSecretShapes(`/verify?signature=${hex}`)).not.toContain(hex);
    expect(redactSecretShapes(`{password: 'x'}`)).toBe(`{password: '${CAPTURE_REDACTED}'}`);
    for (const text of [
      `/reset-password/${'a'.repeat(30)}`.repeat(MB / 46),
      'password_confirmation='.repeat(MB / 22),
      `/${'x/'.repeat(MB / 2)}`,
    ])
      expect(timed(() => redactSecretShapes(text))).toBeLessThan(1000);
  });

  it('keeps capture’s own patterns linear on a megabyte', () => {
    expect(timed(() => redactBinding(`$2y$10$${'a'.repeat(MB)}`))).toBeLessThan(200);
    expect(timed(() => redactBinding('eyJ'.repeat(MB / 3)))).toBeLessThan(200);
    expect(timed(() => redactLogContext(`{"a":"${'b'.repeat(MB)}`, []))).toBeLessThan(1000);
    const body = `--B\r\n${'Content-Disposition: form-data; name="a"\r\n'.repeat(MB / 44)}`;
    const record = routerRecord({
      request: {
        headers: [['Content-Type', 'multipart/form-data; boundary=B']],
        body: {
          type: 'multipart/form-data',
          encoding: null,
          bytes: body.length,
          kept: enc(body),
          truncated: true,
        },
      },
    });
    expect(timed(() => httpPart(record, []))).toBeLessThan(1000);
  });
});
