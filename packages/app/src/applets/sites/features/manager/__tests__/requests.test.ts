import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CAPTURE_PAGE_MAX,
  CAPTURE_REDACTED,
  suiteError,
  type CapturedRequest,
  type CapturedRequestSummary,
} from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPinia, setActivePinia } from 'pinia';

import { CONNECTION_IDS } from '#app/shell/__tests__/harness';
import type { FeatureContext } from '#app/shell/types';
import { attachManager } from '../composables/context';
import {
  curlOf,
  editorPath,
  methodTone,
  multipartParts,
  requestTime,
  statusTone,
} from '../composables/requests';
import { useRequestsStore } from '../stores/requests';
import {
  byTestId,
  click,
  inert,
  mountSites,
  PROJECT_IDS,
  settle,
  showSites,
  showTab,
  SITE_IDS,
  textOf,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// The request inspector (capture and snapshot design §8.4, WP 13.20e): a site's Requests tab on the mock. Only its
// press sends `explained: true`; bodies, mail and logs are text, HTML as its source; Copy as cURL leaves out every
// redacted header; a malformed sites.openRequest id says "not found".

const request = (patch: Partial<CapturedRequest> = {}): CapturedRequest => ({
  requestId: 'r_0192f3a47b2c7d4e8f901a2b3c4d5e6f',
  siteId: 's1',
  via: 'router',
  method: 'POST',
  path: '/refunds',
  status: 500,
  startedAt: '2026-10-28T10:00:00.000Z',
  ms: 12,
  asset: false,
  app: false,
  counts: { queries: 0, slow: 0, logs: 0, errors: 0, mail: 0, jobs: 0 },
  visitor: null,
  query: [{ key: 'page', value: '2' }],
  request: {
    headers: [
      ['Host', 'shop.localhost:8180'],
      ['Cookie', CAPTURE_REDACTED],
      ['X-Api-Key', CAPTURE_REDACTED],
      ['Content-Type', 'application/json'],
    ],
    body: { type: 'application/json', bytes: 12, text: '{"order":42}', truncated: false },
  },
  response: null,
  route: null,
  queries: [],
  logs: [],
  exceptions: [],
  mail: [],
  jobs: [],
  approximate: false,
  truncated: { body: false, queries: false, logs: false },
  ...patch,
});

describe('curlOf', () => {
  it('rebuilds the request without any redacted header, quoting what the shell would read', () => {
    const curl = curlOf(request(), 'http://shop.localhost:8180');

    expect(curl).toBe(
      "curl -X POST 'http://shop.localhost:8180/refunds?page=2' -H 'Host: shop.localhost:8180' " +
        "-H 'Content-Type: application/json' --data-raw '{\"order\":42}'",
    );
    expect(curl).not.toContain(CAPTURE_REDACTED);
    expect(
      curlOf(request({ path: "/it's", request: { headers: [], body: null }, query: [] }), 'http://a'),
    ).toBe("curl -X POST 'http://a/it'\\''s'");
  });

  // Hunt 7: a replay is a fresh request, so the headers the router adds itself stay out, in any spelling.
  it('leaves out the headers the router adds: X-Forwarded-*, X-Request-Id and X-Suite-Via', () => {
    const curl = curlOf(
      request({
        query: [],
        request: {
          headers: [
            ['Accept', 'text/html'],
            ['X-Forwarded-For', '127.0.0.1'],
            ['x-forwarded-proto', 'http'],
            ['X-Forwarded-Host', 'shop.localhost:8180'],
            ['X-Forwarded-Port', '8180'],
            ['X-Request-Id', 'r_0192f3a47b2c7d4e8f901a2b3c4d5e6f'],
            ['X-Suite-Via', 'share'],
          ],
          body: null,
        },
      }),
      'http://a',
    );
    expect(curl).toBe("curl -X POST 'http://a/refunds' -H 'Accept: text/html'");
  });

  it('opens an origin relative to the site’s root, and leaves an absolute one as it is', () => {
    expect(editorPath('/Users/ada/shop', 'app/Http/Controllers/Refunds.php')).toBe(
      '/Users/ada/shop/app/Http/Controllers/Refunds.php',
    );
    expect(editorPath('/Users/ada/shop', '/opt/vendor/x.php')).toBe('/opt/vendor/x.php');
  });
});

// Hunt 7: each row says when its request started, to the second; a request from another day says the day too.
describe('requestTime', () => {
  it('gives today’s time to the second, and the date as well for another day', () => {
    const now = new Date(2026, 10, 20, 15, 30, 0);
    const today = requestTime(new Date(2026, 10, 20, 15, 4, 40).toISOString(), now);
    const yesterday = requestTime(new Date(2026, 10, 19, 23, 59, 1).toISOString(), now);
    expect(today).toMatch(/04:40/);
    expect(today).not.toMatch(/19|20/);
    expect(yesterday).toMatch(/59:01/);
    expect(yesterday).toMatch(/19/);
  });
});

describe('the review of #366', () => {
  it('lists a multipart body’s parts, and reads anything else as no parts', () => {
    expect(
      multipartParts(
        JSON.stringify([
          { name: 'title', value: 'Holiday' },
          { name: 'photo', file: 'beach.jpg', type: 'image/jpeg', size: 17 },
        ]),
      ),
    ).toEqual([
      { name: 'title', value: 'Holiday' },
      { name: 'photo', file: 'beach.jpg', type: 'image/jpeg', size: 17 },
    ]);
    expect(multipartParts('not json')).toBeNull();
    expect(multipartParts('{"a":1}')).toBeNull();
    expect(multipartParts('[{"name":1}]')).toBeNull();
  });

  it('never shows a request of another site than the one on screen', async () => {
    setActivePinia(createPinia());
    attachManager({
      core: {
        capture: {
          requests: {
            list: () => Promise.resolve({ items: [], next: null, dropped: 0 }),
            get: () => Promise.resolve(request({ siteId: 'other-site' })),
          },
          mode: { get: () => Promise.resolve({ mode: 'http', appSupported: true, reason: null }) },
        },
      },
      toasts: { show: () => undefined },
      i18n: { t: (key: string) => key },
    } as unknown as FeatureContext);
    const store = useRequestsStore();
    await store.load('s1');

    await store.select('r_0192f3a47b2c7d4e8f901a2b3c4d5e6f');

    expect(store.detail).toBeNull();
  });
});

describe('Export… (13.20)', () => {
  const summary = (n: number) =>
    ({
      requestId: `r_0192f3a47b2c7d4e8f901a2b3c4d${n.toString(16).padStart(4, '0')}`,
    }) as CapturedRequestSummary;

  function attach(exported: (params: unknown) => Promise<{ file: string }>) {
    setActivePinia(createPinia());
    const show = vi.fn();
    const sent: unknown[] = [];
    attachManager({
      core: {
        capture: {
          requests: {
            list: () =>
              Promise.resolve({
                items: Array.from({ length: 250 }, (_, n) => summary(n)),
                next: null,
                dropped: 0,
              }),
          },
          mode: { get: () => Promise.resolve({ mode: 'http', appSupported: true, reason: null }) },
          export: (params: unknown) => {
            sent.push(params);
            return exported(params);
          },
        },
      },
      platform: { isElectron: false },
      dialogs: { prompt: () => Promise.resolve('/Users/dev/Exports') },
      toasts: { show },
      i18n: { t: (key: string) => key },
    } as unknown as FeatureContext);
    return { show, sent };
  }

  it('exports the requests shown, at most a page of them, into the folder picked', async () => {
    const { show, sent } = attach(() => Promise.resolve({ file: '/Users/dev/Exports/shop-requests.ndjson' }));
    const store = useRequestsStore();
    await store.load('s1');

    await store.exportShown();

    expect(sent).toEqual([
      {
        requestIds: Array.from({ length: CAPTURE_PAGE_MAX }, (_, n) => summary(n).requestId),
        path: '/Users/dev/Exports',
      },
    ]);
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
  });

  it('says nothing when the folder wasn’t chosen in the dialog', async () => {
    const { show } = attach(() =>
      Promise.reject(suiteError('INVALID_INPUT', 'Exports wasn’t chosen', { data: { reason: 'notChosen' } })),
    );
    const store = useRequestsStore();
    await store.load('s1');

    await store.exportShown();

    expect(show).not.toHaveBeenCalled();
  });
});

describe('explained: true', () => {
  it('is sent only by the inspector’s press component', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
    const sources: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const file = path.join(dir, name);
        if (statSync(file).isDirectory()) {
          if (name !== '__tests__') walk(file);
        } else if (/\.(ts|vue)$/.test(name) && /explained:\s*true/.test(readFileSync(file, 'utf8')))
          sources.push(path.relative(root, file));
      }
    };
    walk(root);

    expect(sources).toEqual([path.join('features', 'manager', 'components', 'RecordAppPress.vue')]);
  });
});

describe('the Requests tab', () => {
  let app: TestApp;
  afterEach(() => app.unmount());

  async function openRequests(): Promise<void> {
    app = await mountSites();
    await showSites(app);
    byTestId(`sites.sidebar.site.${SITE_IDS.shop}`)!.click();
    await showTab('requests');
    await waitFor('sites.requests.list');
    await settle(100);
  }
  const rows = () =>
    [...document.querySelectorAll('[data-testid^="sites.requests.row."]')].map((row) => row.textContent);

  it('lists without assets, shows an HTML answer as its source, and records the app side only after the press', async () => {
    await openRequests();
    expect(rows().some((text) => text?.includes('/orders'))).toBe(true);
    expect(rows().some((text) => text?.includes('/favicon.ico'))).toBe(false);
    // Hunt 7: a row keeps its path's query, whole in its tooltip, and says when the request started.
    const orders = document.querySelector<HTMLElement>(
      '[data-testid^="sites.requests.row."][data-path="/orders?page=2"]',
    )!;
    expect(orders.querySelector('[title="/orders?page=2"]')?.textContent).toBe('/orders?page=2');
    expect(orders.querySelector('time')?.textContent).toMatch(/\d:\d\d:\d\d/);

    document.querySelector<HTMLElement>('[data-testid^="sites.requests.row."][data-path="/"]')!.click();
    (await waitFor('sites.requests.detail.tab.response')).dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, button: 0 }),
    );
    const body = await waitFor('sites.requests.response.body');
    expect(body.tagName).toBe('PRE');
    expect(body.children).toHaveLength(0);

    expect(byTestId('sites.requests.mode')!.textContent).toBe('Recording requests');
    byTestId('sites.requests.recordApp')!.click();
    (await waitFor('sites.requests.recordApp.confirm')).click();
    await waitFor('sites.requests.modeFull', 5_000);
  });

  it('tells requests the filters hide apart from none recorded yet, and Clear filters shows them again', async () => {
    await openRequests();
    const search = byTestId('sites.requests.filter.text') as HTMLInputElement;
    search.value = 'no-such-path';
    search.dispatchEvent(new Event('input'));
    await waitFor('sites.requests.noMatch');
    expect(byTestId('sites.requests.empty')).toBeNull();
    expect(textOf('sites.requests.noMatch')).toContain('No request matches these filters.');
    (await waitFor('shared.emptyState.clearFilters')).click();
    await until(() => rows().some((text) => text?.includes('/orders')));
  });

  it('Delete all requests asks first and says the filters don’t limit it; Cancel keeps them (audit item 47)', async () => {
    await openRequests();
    const before = rows().length;
    expect(before).toBeGreaterThan(0);
    expect(byTestId('sites.requests.clear')!.textContent?.trim()).toBe('Delete all requests…');
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValueOnce(false);
    byTestId('sites.requests.clear')!.click();
    await settle(50);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('not only the ones shown') as string,
        confirmLabel: 'Delete all requests',
        destructive: true,
      }),
    );
    expect(rows()).toHaveLength(before);
    confirm.mockResolvedValueOnce(true);
    byTestId('sites.requests.clear')!.click();
    await settle(200);
    expect(rows()).toHaveLength(0);
  });

  it('says Stop recording the app restarts PHP (audit item 48)', async () => {
    await openRequests();
    byTestId('sites.requests.recordApp')!.click();
    (await waitFor('sites.requests.recordApp.confirm')).click();
    expect((await waitFor('sites.requests.stopApp', 5_000)).textContent?.trim()).toBe(
      'Stop recording the app (restarts PHP)',
    );
  });

  it('exports the requests shown from the ··· menu, and says where the file went', async () => {
    await openRequests();
    const shown = rows().length;
    const sent = watchParams(app, 'capture.export');
    vi.spyOn(app.shell.dialogs, 'prompt').mockResolvedValueOnce('/Users/dev/Exports');
    const toast = vi.spyOn(app.shell.toasts, 'show');
    const trigger = await waitFor('sites.requests.menu');
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    trigger.click();
    (await waitFor('sites.requests.export')).click();
    await until(() => toast.mock.calls.length > 0);

    expect(sent).toHaveLength(1);
    expect((sent[0] as { requestIds: string[] }).requestIds).toHaveLength(shown);
    expect(toast.mock.calls[0]?.[0]).toMatchObject({
      kind: 'success',
      reason: expect.stringMatching(/^\/Users\/dev\/Exports\/.*\.ndjson$/) as string,
    });
  });

  it('hands a query to the database applet’s plan on a connection the user picks, values as captured (13.20e)', async () => {
    await openRequests();
    byTestId('sites.requests.recordApp')!.click();
    (await waitFor('sites.requests.recordApp.confirm')).click();
    await waitFor('sites.requests.modeFull', 5_000);
    document
      .querySelector<HTMLElement>('[data-testid^="sites.requests.row."][data-path="/refunds"]')!
      .click();
    (await waitFor('sites.requests.detail.tab.queries')).dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, button: 0 }),
    );
    const explain = await waitFor('sites.requests.query.0.explain');
    expect(explain.textContent).toContain('Explain in');
    // The redacted value would give the plan of other values, so its query says why Explain is off.
    expect(inert('sites.requests.query.2.explain')).toBe(true);

    const execute = vi.spyOn(app.shell.commands, 'execute');
    explain.click();
    // shop · Local links only a SQLite connection, and the query ran on MySQL: the saved ones that fit are offered.
    expect((await waitFor('sites.picker.reason')).textContent).toContain(
      'This query ran on mysql, and no connection linked to Local runs that.',
    );
    expect(byTestId(`sites.picker.option.${CONNECTION_IDS.localSqlite}`)).toBeNull();
    await click(`sites.picker.option.${CONNECTION_IDS.devMaria}`);
    await click('sites.picker.continue');
    await until(() => execute.mock.calls.some(([id]) => id === 'database.openSqlWithPlan'));

    expect(execute).toHaveBeenCalledWith('database.openSqlWithPlan', {
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      targetId: CONNECTION_IDS.devMaria,
      payload: { sql: 'select * from `orders` where `id` = ? limit 1', bindings: [1042], mode: 'plan' },
    });
  });

  it('says “not found” for a malformed or unknown request id', async () => {
    await openRequests();
    const toast = vi.spyOn(app.shell.toasts, 'show');

    await app.shell.commands.execute('sites.openRequest', { payload: { requestId: '../../etc/passwd' } });
    await app.shell.commands.execute('sites.openRequest', {
      payload: { requestId: 'r_0192f3a47b2c7d4e8f901a2b3c4d5e6f' },
    });
    await settle(50);

    expect(toast).toHaveBeenCalledTimes(2);
    expect(toast.mock.calls.every(([shown]) => /not found/i.test(shown.title))).toBe(true);
  });
});

// UI design pass v2 (board OutRequests): a status and a method in their colours.
describe('request tones', () => {
  it('colours a status by its class, and no status grey', () => {
    expect([200, 204, 302, 404, 422, 500, 503, null].map(statusTone)).toEqual([
      'success',
      'success',
      'info',
      'warning',
      'warning',
      'danger',
      'danger',
      'neutral',
    ]);
  });

  it('colours GET blue, POST green, PUT and PATCH amber, DELETE red, and the rest grey', () => {
    expect(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].map(methodTone)).toEqual([
      'info',
      'success',
      'warning',
      'warning',
      'danger',
      'neutral',
    ]);
  });
});
