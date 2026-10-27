import { describe, expect, it } from 'vitest';

import {
  CAPTURE_EVENTS,
  CAPTURE_METHODS,
  CAPTURE_REDACTED,
  CAPTURE_REDACTED_HEADERS,
  CAPTURE_REQUEST_ID_PATTERN,
  CAPTURED_REQUEST_ID_PATTERN,
  CapturedQuerySchema,
  CapturedRequestSchema,
  CapturedRequestSummarySchema,
  CodeRunEventSchema,
  NAMESPACE_OWNERS,
  QueryFactsSchema,
  defaultSettings,
  type CapturedRequest,
  type CapturedRequestSummary,
} from '../index';

// Capture and snapshot design §3, §8 and §16.1 (2.34.0): the capture.* namespace, its records and their bounds.

const REQUEST_ID = 'r_0192f3a47b2c7d4e8f901a2b3c4d5e6f';
const APP_ID = 'a_0192f3a47b2c7d4e9f901a2b3c4d5e6f';

const summary: CapturedRequestSummary = {
  requestId: REQUEST_ID,
  siteId: 'site-1',
  via: 'router',
  method: 'POST',
  path: '/refunds',
  status: 500,
  startedAt: '2026-10-27T09:15:31.000Z',
  ms: 182,
  asset: false,
  app: true,
  counts: { queries: 1, slow: 0, logs: 1, errors: 1, mail: 1, jobs: 1 },
};

const record: CapturedRequest = {
  ...summary,
  visitor: null,
  query: [{ key: '_token', value: CAPTURE_REDACTED }],
  request: {
    headers: [
      ['host', 'shop.localhost'],
      ['cookie', CAPTURE_REDACTED],
    ],
    body: { type: 'application/json', bytes: 27, text: '{"order":1042,"amount":10}', truncated: false },
  },
  response: { headers: [['content-type', 'text/html']], body: null },
  route: { name: 'refunds.store', uri: 'refunds' },
  queries: [
    {
      sql: 'select * from "orders" where "id" = ?',
      bindings: [1042],
      timeMs: 1.2,
      connection: 'pgsql',
      origin: { file: 'app/Http/Controllers/RefundController.php', line: 38 },
      driver: 'pgsql',
      database: 'shop',
      rows: null,
      altered: false,
    },
  ],
  logs: [
    {
      level: 'error',
      message: 'Refund failed',
      context: '{"order":1042}',
      channel: 'stack',
      at: summary.startedAt,
    },
  ],
  exceptions: [
    {
      class: 'ErrorException',
      message: 'Undefined variable $refund',
      file: 'app/Http/Controllers/RefundController.php',
      line: 41,
      trace: [{ file: 'app/Http/Controllers/RefundController.php', line: 41, call: 'store', vendor: false }],
    },
  ],
  mail: [
    {
      mailer: 'smtp',
      subject: 'Your refund',
      from: ['shop@example.test'],
      to: ['ana@example.test'],
      cc: [],
      bcc: [],
      text: 'We could not refund order 1042.',
      html: null,
      attachments: [{ name: 'receipt.pdf', type: 'application/pdf', size: 2048 }],
    },
  ],
  jobs: [
    {
      job: 'App\\Jobs\\NotifyAccounts',
      queue: 'default',
      connection: 'database',
      delay: null,
      payloadBytes: 412,
      at: summary.startedAt,
    },
  ],
  approximate: false,
  truncated: { body: false, queries: false, logs: false },
};

const params = <M extends keyof typeof CAPTURE_METHODS>(name: M): (typeof CAPTURE_METHODS)[M]['params'] =>
  CAPTURE_METHODS[name].params;

describe('capture (capture and snapshot design §8)', () => {
  it('is a shared namespace, implemented in WP 13.20 (13.20d)', () => {
    expect(NAMESPACE_OWNERS.capture).toBe('shared');
    for (const spec of Object.values(CAPTURE_METHODS)) expect(spec.impl).toBe('13.20');
    expect(Object.keys(CAPTURE_METHODS).sort()).toEqual([
      'capture.export',
      'capture.mode.get',
      'capture.mode.set',
      'capture.requests.clear',
      'capture.requests.get',
      'capture.requests.list',
    ]);
    expect(CAPTURE_EVENTS['capture.requests.added'].routing).toBe('broadcast');
  });

  it('takes request ids only in their pattern: r_ or a_ and a UUIDv7 without dashes (§3.3)', () => {
    expect(CAPTURED_REQUEST_ID_PATTERN.test(REQUEST_ID)).toBe(true);
    expect(CAPTURED_REQUEST_ID_PATTERN.test(APP_ID)).toBe(true);
    // The router's own: what the review window keeps from X-Request-Id.
    expect(CAPTURE_REQUEST_ID_PATTERN.test(REQUEST_ID)).toBe(true);
    expect(CAPTURE_REQUEST_ID_PATTERN.test(APP_ID)).toBe(false);
    for (const bad of [
      'r_0192f3a4-7b2c-7d4e-8f90-1a2b3c4d5e6f', // dashes
      'r_0192f3a47b2c4d4e8f901a2b3c4d5e6f', // a UUIDv4
      'x_0192f3a47b2c7d4e8f901a2b3c4d5e6f',
      'r_0192F3A47B2C7D4E8F901A2B3C4D5E6F',
      `${REQUEST_ID}0`,
      '../r_0192f3a47b2c7d4e8f901a2b3c4d5e6f',
    ])
      expect(CAPTURED_REQUEST_ID_PATTERN.test(bad), bad).toBe(false);
    expect(params('capture.requests.get').safeParse({ requestId: REQUEST_ID }).success).toBe(true);
    expect(params('capture.requests.get').safeParse({ requestId: 'q1' }).success).toBe(false);
  });

  it('bounds every param of the list: site, times, filter, cursor and a limit of at most 200', () => {
    const list = params('capture.requests.list');
    expect(list.parse({ siteId: 'site-1' })).toEqual({ siteId: 'site-1' });
    expect(
      list.safeParse({
        siteId: 'site-1',
        since: '2026-10-27T09:00:00.000Z',
        until: '2026-10-27T10:00:00+10:00',
        filter: { text: 'refunds', status: 'error', hasErrors: true, hideAssets: false },
        cursor: 'c1',
        limit: 200,
      }).success,
    ).toBe(true);
    for (const bad of [
      {},
      { siteId: '' },
      { siteId: 'x'.repeat(65) },
      { siteId: 'site-1', since: 'yesterday' },
      { siteId: 'site-1', limit: 201 },
      { siteId: 'site-1', limit: 0 },
      { siteId: 'site-1', cursor: 'c'.repeat(257) },
      { siteId: 'site-1', filter: { text: 't'.repeat(257) } },
      { siteId: 'site-1', filter: { status: 'redirect' } },
      { siteId: 'site-1', filter: { other: true } },
      { siteId: 'site-1', extra: 1 },
    ])
      expect(list.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it('hides assets by default', () => {
    const list = params('capture.requests.list');
    expect(list.parse({ siteId: 's', filter: {} }).filter).toEqual({ hideAssets: true });
  });

  it('exports at most 200 requests, to an absolute path', () => {
    const exportParams = params('capture.export');
    expect(exportParams.safeParse({ requestIds: [REQUEST_ID], path: '/Users/dev/Desktop' }).success).toBe(
      true,
    );
    expect(exportParams.safeParse({ requestIds: [], path: '/tmp' }).success).toBe(false);
    expect(
      exportParams.safeParse({ requestIds: Array.from({ length: 201 }, () => REQUEST_ID), path: '/tmp' })
        .success,
    ).toBe(false);
    expect(exportParams.safeParse({ requestIds: [REQUEST_ID], path: 'Desktop' }).success).toBe(false);
    expect(exportParams.safeParse({ requestIds: [REQUEST_ID], path: `/${'a'.repeat(4096)}` }).success).toBe(
      false,
    );
  });

  it('sets full only with the inspector’s press, which explained the recorder first (§4.5)', () => {
    const set = params('capture.mode.set');
    expect(set.safeParse({ siteId: 's', mode: 'off' }).success).toBe(true);
    expect(set.safeParse({ siteId: 's', mode: 'http' }).success).toBe(true);
    expect(set.safeParse({ siteId: 's', mode: 'full', explained: true }).success).toBe(true);
    expect(set.safeParse({ siteId: 's', mode: 'full' }).success).toBe(false);
    expect(set.safeParse({ siteId: 's', mode: 'full', explained: false }).success).toBe(false);
    expect(set.safeParse({ siteId: 's', mode: 'http', explained: true }).success).toBe(false);
    expect(set.safeParse({ siteId: 's', mode: 'all' }).success).toBe(false);
  });

  it('says whether the app side can record, and why not as a reason code', () => {
    const state = CAPTURE_METHODS['capture.mode.get'].result;
    expect(state.safeParse({ mode: 'http', appSupported: true, reason: null }).success).toBe(true);
    expect(state.safeParse({ mode: 'http', appSupported: false, reason: 'notLaravel' }).success).toBe(true);
    expect(state.safeParse({ mode: 'http', appSupported: false, reason: 'Needs Laravel' }).success).toBe(
      false,
    );
  });

  it('parses a whole record, and its summary is the list item', () => {
    expect(CapturedRequestSchema.parse(record)).toEqual(record);
    expect(CapturedRequestSummarySchema.parse(summary)).toEqual(summary);
    expect(
      CAPTURE_METHODS['capture.requests.list'].result.safeParse({ items: [summary], next: null, dropped: 0 })
        .success,
    ).toBe(true);
  });

  it('caps a record’s parts as §3.1 and §3.2 say', () => {
    const over = (patch: Partial<CapturedRequest>) =>
      CapturedRequestSchema.safeParse({ ...record, ...patch }).success;
    expect(over({ path: `/${'a'.repeat(2048)}` })).toBe(false);
    const header = ['x-a', 'v'] as [string, string];
    expect(over({ request: { headers: Array.from({ length: 101 }, () => header), body: null } })).toBe(false);
    expect(over({ request: { headers: [['x-a', 'v'.repeat(4097)]], body: null } })).toBe(false);
    expect(over({ queries: Array.from({ length: 1001 }, () => record.queries[0]!) })).toBe(false);
    expect(over({ logs: Array.from({ length: 501 }, () => record.logs[0]!) })).toBe(false);
    expect(over({ exceptions: Array.from({ length: 21 }, () => record.exceptions[0]!) })).toBe(false);
    expect(over({ mail: Array.from({ length: 51 }, () => record.mail[0]!) })).toBe(false);
    expect(over({ jobs: Array.from({ length: 101 }, () => record.jobs[0]!) })).toBe(false);
    const exception = record.exceptions[0]!;
    expect(
      over({ exceptions: [{ ...exception, trace: Array.from({ length: 51 }, () => exception.trace[0]!) }] }),
    ).toBe(false);
    expect(over({ logs: [{ ...record.logs[0]!, message: 'é'.repeat(2049) }] })).toBe(false);
    expect(over({ mail: [{ ...record.mail[0]!, subject: 's'.repeat(999) }] })).toBe(false);
    expect(
      over({ mail: [{ ...record.mail[0]!, to: Array.from({ length: 51 }, () => 'a@example.test') }] }),
    ).toBe(false);
    expect(over({ mail: [{ ...record.mail[0]!, html: 'h'.repeat(65 * 1024) }] })).toBe(false);
    expect(over({ requestId: 'q1' })).toBe(false);
  });

  it('keeps a body of at most 1 MiB, the most capture.bodyKiB allows', () => {
    const body = (text: string) => ({ type: 'text/plain', bytes: text.length, text, truncated: false });
    const withBody = (text: string) =>
      CapturedRequestSchema.safeParse({ ...record, request: { headers: [], body: body(text) } }).success;
    expect(withBody('a'.repeat(1024 * 1024))).toBe(true);
    expect(withBody('a'.repeat(1024 * 1024 + 1))).toBe(false);
  });

  it('fails closed on a record whose secret headers aren’t redacted, on either side', () => {
    const leak = (side: 'request' | 'response', name: string) =>
      CapturedRequestSchema.safeParse({
        ...record,
        [side]: { headers: [[name, 'laravel_session=abc']], body: null },
      }).success;
    for (const name of ['Cookie', 'set-cookie', 'AUTHORIZATION', 'Proxy-Authorization']) {
      expect(leak('request', name), name).toBe(false);
      expect(leak('response', name), name).toBe(false);
    }
    expect(leak('request', 'accept')).toBe(true);
  });

  it('names the headers whose values are never kept', () => {
    expect([...CAPTURE_REDACTED_HEADERS]).toEqual([
      'cookie',
      'set-cookie',
      'authorization',
      'proxy-authorization',
    ]);
    expect(CAPTURE_REDACTED).toBe('[redacted]');
  });

  it('defaults its settings as §5 says, within their bounds', () => {
    const settings = defaultSettings();
    expect(settings['capture.retentionHours']).toBe(24);
    expect(settings['capture.siteMiB']).toBe(256);
    expect(settings['capture.bodyKiB']).toBe(64);
  });
});

describe('query facts, shared by the code query event and capture (§7, §16.1)', () => {
  const facts = record.queries[0]!;

  it('keeps the code query event’s shape unchanged', () => {
    const event = { type: 'query', ...facts, scratchpadLine: 3 };
    expect(CodeRunEventSchema.parse(event)).toEqual(event);
    // The run-code loader's minimal query, from before the lens's facts.
    const minimal = { type: 'query', sql: 'select 1', bindings: [], timeMs: 0, connection: 'mysql' };
    expect(CodeRunEventSchema.parse(minimal)).toEqual(minimal);
    // A run's SQL isn't capped by the event: only capture caps it.
    expect(CodeRunEventSchema.safeParse({ ...minimal, sql: 's'.repeat(70 * 1024) }).success).toBe(true);
  });

  it('is the same object for both, and capture bounds it', () => {
    expect(Object.keys(CapturedQuerySchema.shape).sort()).toEqual(Object.keys(QueryFactsSchema.shape).sort());
    expect(CapturedQuerySchema.safeParse(facts).success).toBe(true);
    expect(CapturedQuerySchema.safeParse({ ...facts, sql: 's'.repeat(64 * 1024 + 1) }).success).toBe(false);
    expect(
      CapturedQuerySchema.safeParse({ ...facts, bindings: Array.from({ length: 1001 }, () => 1) }).success,
    ).toBe(false);
    expect(CapturedQuerySchema.safeParse({ ...facts, bindings: ['b'.repeat(10_241)] }).success).toBe(false);
    expect(CapturedQuerySchema.safeParse({ ...facts, origin: { file: 'a.php', line: 0 } }).success).toBe(
      false,
    );
  });
});
