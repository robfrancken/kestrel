import { CAPTURE_REDACTED, type CapturedRequest, type CapturedQuery } from '@suite/contracts';

// Capture and snapshot design §3 and §5.1: what the mock's sites recorded, already redacted as the core stores it.
// `routerVisit` is a short visit the router saw (the HTTP side only); `appVisit` is what the pages record once the
// app side is on (`full`): queries with their origins, a log, an exception, mail and a job.

export interface VisitContext {
  siteId: string;
  host: string; // <slug>.localhost
  /** The record's request id at `at` (ms since the epoch): ids sort by time. */
  id: (at: number) => string;
  /** The request started `secondsAgo` before now. */
  at: (secondsAgo: number) => number;
}

const NONE = { queries: 0, slow: 0, logs: 0, errors: 0, mail: 0, jobs: 0 };

function request(
  context: VisitContext,
  secondsAgo: number,
  fields: Pick<CapturedRequest, 'method' | 'path' | 'status' | 'ms'> & Partial<CapturedRequest>,
): CapturedRequest {
  const at = context.at(secondsAgo);
  return {
    requestId: context.id(at),
    siteId: context.siteId,
    via: 'router',
    startedAt: new Date(at).toISOString(),
    asset: false,
    app: false,
    counts: NONE,
    visitor: null,
    query: [],
    request: {
      headers: [
        ['host', context.host],
        ['user-agent', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0)'],
        ['cookie', CAPTURE_REDACTED],
      ],
      body: null,
    },
    response: { headers: [['content-type', 'text/html; charset=UTF-8']], body: null },
    route: null,
    queries: [],
    logs: [],
    exceptions: [],
    mail: [],
    jobs: [],
    approximate: false,
    truncated: { body: false, queries: false, logs: false },
    ...fields,
  };
}

const html = (text: string) => ({ type: 'text/html', bytes: text.length, text, truncated: false });
const json = (value: unknown) => {
  const text = JSON.stringify(value);
  return { type: 'application/json', bytes: text.length, text, truncated: false };
};

/** Six requests, newest first: pages, an asset, a failed refund and an unauthenticated API call. */
export function routerVisit(context: VisitContext): CapturedRequest[] {
  return [
    request(context, 4, {
      method: 'GET',
      path: '/favicon.ico',
      status: 404,
      ms: 3,
      asset: true,
      response: { headers: [['content-type', 'image/x-icon']], body: null },
    }),
    request(context, 12, {
      method: 'GET',
      path: '/api/user',
      status: 401,
      ms: 21,
      request: {
        headers: [
          ['host', context.host],
          ['accept', 'application/json'],
          ['authorization', CAPTURE_REDACTED],
        ],
        body: null,
      },
      response: {
        headers: [['content-type', 'application/json']],
        body: json({ message: 'Unauthenticated.' }),
      },
    }),
    request(context, 31, {
      method: 'POST',
      path: '/refunds',
      status: 500,
      ms: 182,
      request: {
        headers: [
          ['host', context.host],
          ['content-type', 'application/json'],
          ['x-csrf-token', CAPTURE_REDACTED],
          ['cookie', CAPTURE_REDACTED],
        ],
        body: json({ order: 1042, amount: '10.00', _token: CAPTURE_REDACTED }),
      },
      response: {
        headers: [
          ['content-type', 'text/html; charset=UTF-8'],
          ['set-cookie', CAPTURE_REDACTED],
        ],
        body: html('<!DOCTYPE html><title>Server Error</title><h1>500</h1>'),
      },
    }),
    request(context, 47, {
      method: 'GET',
      path: '/orders',
      status: 200,
      ms: 64,
      query: [{ key: 'page', value: '2' }],
      response: { headers: [['content-type', 'text/html; charset=UTF-8']], body: html('<h1>Orders</h1>') },
    }),
    request(context, 52, {
      method: 'GET',
      path: '/build/assets/app-4f2a91.js',
      status: 200,
      ms: 2,
      asset: true,
      response: {
        headers: [['content-type', 'text/javascript']],
        body: { type: 'text/javascript', bytes: 48_211, text: null, truncated: false },
      },
    }),
    request(context, 58, {
      method: 'GET',
      path: '/',
      status: 200,
      ms: 38,
      response: {
        headers: [
          ['content-type', 'text/html; charset=UTF-8'],
          ['set-cookie', CAPTURE_REDACTED],
        ],
        body: html('<!DOCTYPE html><title>Shop</title><h1>Welcome</h1>'),
      },
    }),
  ];
}

const query = (
  sql: string,
  bindings: CapturedQuery['bindings'],
  timeMs: number,
  line: number,
  file: string,
) => ({
  sql,
  bindings,
  timeMs,
  connection: 'mysql',
  origin: { file, line },
  driver: 'mysql',
  database: 'shop',
  rows: null,
  altered: false,
});

const ORDERS = 'app/Http/Controllers/OrderController.php';
const REFUNDS = 'app/Http/Controllers/RefundController.php';

/** The pages again with the app side on, newest first: an order list and the failing refund. */
export function appVisit(context: VisitContext): CapturedRequest[] {
  const at = new Date(context.at(1)).toISOString();
  const refundQueries = [
    query('select * from `orders` where `id` = ? limit 1', [1042], 1.4, 18, REFUNDS),
    query('select * from `users` where `id` = ? limit 1', [7], 0.9, 19, REFUNDS),
    // A token-shaped binding is redacted, and the query marked altered: Explain is off for it (§5.1).
    {
      ...query(
        'update `users` set `remember_token` = ? where `id` = ?',
        [CAPTURE_REDACTED, 7],
        2.1,
        27,
        REFUNDS,
      ),
      altered: true,
    },
  ];
  const orderQueries = [
    query('select * from `orders` order by `created_at` desc limit 15 offset 15', [], 3.2, 24, ORDERS),
    query('select * from `customers` where `customers`.`id` in (3, 8, 12, 15, 21)', [], 1.1, 24, ORDERS),
    query('select count(*) as aggregate from `orders`', [], 141.7, 25, ORDERS),
  ];
  return [
    request(context, 1, {
      method: 'POST',
      path: '/refunds',
      status: 500,
      ms: 176,
      app: true,
      counts: { queries: refundQueries.length, slow: 0, logs: 1, errors: 1, mail: 1, jobs: 1 },
      route: { name: 'refunds.store', uri: 'refunds' },
      request: {
        headers: [
          ['host', context.host],
          ['content-type', 'application/json'],
          ['x-csrf-token', CAPTURE_REDACTED],
          ['cookie', CAPTURE_REDACTED],
        ],
        body: json({ order: 1042, amount: '10.00', _token: CAPTURE_REDACTED }),
      },
      response: {
        headers: [['content-type', 'text/html; charset=UTF-8']],
        body: html('<!DOCTYPE html><title>Server Error</title><h1>500</h1>'),
      },
      queries: refundQueries,
      logs: [
        {
          level: 'error',
          message: 'Refund failed for order 1042',
          context: JSON.stringify({ order: 1042, gateway: 'stripe', api_key: CAPTURE_REDACTED }),
          channel: 'stack',
          at,
        },
      ],
      exceptions: [
        {
          class: 'ErrorException',
          message: 'Undefined variable $refund',
          file: REFUNDS,
          line: 41,
          trace: [
            {
              file: REFUNDS,
              line: 41,
              call: 'App\\Http\\Controllers\\RefundController->store()',
              vendor: false,
            },
            {
              file: 'vendor/laravel/framework/src/Illuminate/Routing/Controller.php',
              line: 54,
              call: 'Illuminate\\Routing\\Controller->callAction()',
              vendor: true,
            },
          ],
        },
      ],
      mail: [
        {
          mailer: 'smtp',
          subject: 'We couldn’t refund order 1042',
          from: ['shop@example.test'],
          to: ['ana@example.test'],
          cc: [],
          bcc: [],
          text: 'Hi Ana, your refund for order 1042 didn’t go through. We’re on it.',
          html: '<p>Hi Ana, your refund for order 1042 didn’t go through. We’re on it.</p>',
          attachments: [],
        },
      ],
      jobs: [
        {
          job: 'App\\Jobs\\NotifyAccounts',
          queue: 'default',
          connection: 'database',
          delay: null,
          payloadBytes: 412,
          at,
        },
      ],
    }),
    request(context, 2, {
      method: 'GET',
      path: '/orders',
      status: 200,
      ms: 158,
      app: true,
      counts: { queries: orderQueries.length, slow: 1, logs: 0, errors: 0, mail: 0, jobs: 0 },
      route: { name: 'orders.index', uri: 'orders' },
      query: [{ key: 'page', value: '2' }],
      response: { headers: [['content-type', 'text/html; charset=UTF-8']], body: html('<h1>Orders</h1>') },
      queries: orderQueries,
    }),
  ];
}
