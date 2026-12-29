import type { ShareTool, Site, SiteShare } from '@suite/contracts';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FeatureContext } from '#app/shell/types';
import { attachManager } from '../composables/context';
import { keyedUrl, minutesLeft, shareActive, usesVite } from '../composables/shares';
import catalog from '../locales/en.json';
import { useSharesStore } from '../stores/shares';
import {
  byTestId,
  click,
  menuItem,
  mountSites,
  otherWindow,
  settle,
  showSites,
  SITE_IDS,
  textOf,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// The Share dialog's logic (local sites Phase 3 plan §3.4, PR 15): the key rides only in the URL the dialog builds for
// Copy and the QR code; minutes left count up to the next minute; a site with Vite's dev server gets the warning. A
// share's start that rejects because Stop raced it says nothing; a token is sent once and never kept.

const share = (patch: Partial<SiteShare> = {}): SiteShare => ({
  kind: 'cloudflare',
  state: 'on',
  url: 'https://quiet-river-4821.trycloudflare.com/',
  address: null,
  startedAt: '2026-10-28T10:00:00.000Z',
  expiresAt: '2026-10-28T11:00:00.000Z',
  requireKey: true,
  problem: null,
  recordingVisitors: false,
  ...patch,
});

describe('a missing tunnel tool', () => {
  it('says how to get cloudflared onto PATH where {brand} has no build of it for this computer', () => {
    const text = catalog.sites.share.toolMissing.cloudflare;
    expect(text).toContain('cloudflared');
    expect(text).toContain('PATH');
    expect(text).not.toContain('Runtimes');
  });
});

describe('share helpers', () => {
  it('appends the key to the URL for Copy and the QR code, and only then', () => {
    expect(keyedUrl('https://a.trycloudflare.com/', '0123456789abcdef0123456789abcdef')).toBe(
      'https://a.trycloudflare.com/?share-key=0123456789abcdef0123456789abcdef',
    );
    expect(keyedUrl('http://192.168.1.20:12000/', null)).toBe('http://192.168.1.20:12000/');
  });

  it('counts the minutes left up to the next one, and none once past', () => {
    expect(minutesLeft(share(), Date.parse('2026-10-28T10:07:30.000Z'))).toBe(53);
    expect(minutesLeft(share(), Date.parse('2026-10-28T11:00:01.000Z'))).toBe(0);
  });

  it('tells a share that is on or starting, and a site with Vite’s dev server', () => {
    expect([share(), share({ state: 'starting', url: null })].every(shareActive)).toBe(true);
    expect(shareActive(share({ state: 'ended', problem: 'expired', url: null }))).toBe(false);
    expect(shareActive(null)).toBe(false);
    const site = (keys: string[]) => ({ processes: keys.map((key) => ({ key })) }) as unknown as Site;
    expect(usesVite(site(['web', 'vite']))).toBe(true);
    expect(usesVite(site(['web', 'queue']))).toBe(false);
  });
});

describe('the shares store', () => {
  const toasts: unknown[] = [];
  const calls: unknown[] = [];
  let rejectStart: (error: unknown) => void = () => undefined;
  let answer = false;
  const confirm = vi.fn(() => Promise.resolve(answer));
  const tools: ShareTool[] = [
    { kind: 'ngrok', binary: '/opt/ngrok', version: '3', managed: false, hasToken: false, tokenNeeded: true },
  ];

  beforeEach(() => {
    setActivePinia(createPinia());
    toasts.length = 0;
    calls.length = 0;
    answer = false;
    confirm.mockClear();
    attachManager({
      core: {
        sites: {
          shares: {
            start: () => new Promise((_resolve, reject) => (rejectStart = reject)),
            stop: (params: unknown) => {
              calls.push(['stop', params]);
              return Promise.resolve();
            },
            setToken: (params: unknown) => {
              calls.push(['setToken', params]);
              tools[0]!.hasToken = (params as { token: string | null }).token !== null;
              return Promise.resolve();
            },
            tools: () => Promise.resolve({ tools: structuredClone(tools), addresses: [] }),
          },
        },
      },
      toasts: { show: (toast: unknown) => void toasts.push(toast) },
      dialogs: { confirm },
      i18n: {
        t: (key: string, params?: Record<string, unknown>) =>
          `${key}${params ? ` ${JSON.stringify(params)}` : ''}`,
      },
    } as unknown as FeatureContext);
  });
  afterEach(() => vi.restoreAllMocks());

  it('says nothing when a start rejects because Stop raced it, and shows any other failure', async () => {
    const store = useSharesStore();
    const raced = store.start({
      siteId: 's1',
      kind: 'cloudflare',
      minutes: 60,
      requireKey: true,
      recordVisitors: false,
    });
    await store.stop('s1');
    rejectStart(Object.assign(new Error('The share ended'), { code: 'INVALID_INPUT' }));
    await raced;
    expect(toasts).toEqual([]);
    expect(calls).toEqual([['stop', { siteId: 's1' }]]);

    const failed = store.start({
      siteId: 's1',
      kind: 'cloudflare',
      minutes: 60,
      requireKey: true,
      recordVisitors: false,
    });
    rejectStart(Object.assign(new Error('cloudflared exited'), { code: 'TOOL_FAILED' }));
    await failed;
    expect(toasts).toHaveLength(1);
  });

  it('sends a token once and keeps only whether one is set', async () => {
    const store = useSharesStore();
    await store.loadTools();

    await store.saveToken('ngrok', 'secret-token-DISTINCT');

    expect(calls).toEqual([['setToken', { kind: 'ngrok', token: 'secret-token-DISTINCT' }]]);
    expect(store.tools?.tools[0]?.hasToken).toBe(true);
    expect(JSON.stringify(store.$state)).not.toContain('DISTINCT');
  });

  it('asks before it deletes a saved token, naming it, and Cancel keeps it (UI clarity audit 2, item 1)', async () => {
    const store = useSharesStore();
    tools[0]!.hasToken = true;
    await store.loadTools();

    await store.deleteToken('ngrok');
    expect(confirm).toHaveBeenCalledWith({
      title: 'sites.share.token.deleteTitle {"name":"sites.share.token.label.ngrok"}',
      message: 'sites.share.token.deleteMessage',
      confirmLabel: 'sites.share.token.deleteConfirm',
      destructive: true,
    });
    expect(calls).toEqual([]);
    expect(store.tools?.tools[0]?.hasToken).toBe(true);

    answer = true;
    await store.deleteToken('ngrok');
    expect(calls).toEqual([['setToken', { kind: 'ngrok', token: null }]]);
    expect(store.tools?.tools[0]?.hasToken).toBe(false);
  });
});

describe('the Share dialog', () => {
  let app: TestApp;
  afterEach(() => app.unmount());

  it('starts at 60 minutes with the key on and visitors not recorded, warns when the key is off, and about Vite', async () => {
    app = await mountSites();
    await showSites(app);
    byTestId(`sites.sidebar.site.${SITE_IDS.shop}`)!.click();
    await menuItem('sites.header.share');
    await waitFor('sites.share.dialog');

    expect(byTestId('sites.share.minutes.60')?.getAttribute('data-state')).toBe('checked');
    expect(byTestId('sites.share.requireKey')!.getAttribute('aria-checked')).toBe('true');
    expect(byTestId('sites.share.recordVisitors')!.getAttribute('aria-checked')).toBe('false');
    expect(byTestId('sites.share.viteWarning')).not.toBeNull();
    expect(byTestId('sites.share.keyOffWarning')).toBeNull();

    byTestId('sites.share.requireKey')!.click();
    await waitFor('sites.share.keyOffWarning');
  });

  // Round 6 (sites 13.18, Q13): with no cloudflared found, the dialog says {brand} will download its own, and the
  // download asks first as every managed runtime does; once it lands, the tunnel can share.
  it('offers to download cloudflared when none is found, asks first, then shares with it', async () => {
    app = await mountSites();
    // The `sites` scenario has cloudflared installed: take it away first.
    await otherWindow(app).sites.managed.remove({ kind: 'cloudflared', version: '2026.10.3' });
    await showSites(app);
    byTestId(`sites.sidebar.site.${SITE_IDS.shop}`)!.click();
    await menuItem('sites.header.share');
    await waitFor('sites.share.dialog');

    // Hunt 7 S5: the note and its download are Cloudflare's: nothing about them while LAN is chosen.
    await waitFor('sites.share.kind.lan');
    await settle(50);
    expect(byTestId('sites.share.cloudflaredNote')).toBeNull();
    expect(byTestId('sites.share.cloudflaredDownload')).toBeNull();
    await click('sites.share.kind.cloudflare');
    await waitFor('sites.share.cloudflaredDownload');
    expect(textOf('sites.share.cloudflaredNote')).toContain('github.com');
    expect(textOf('sites.share.cloudflaredNote')).toContain('download');

    byTestId('sites.share.cloudflaredDownload')!.click();
    (await waitFor('sites.runtimes.confirm')).click();

    await until(() => byTestId('sites.share.cloudflaredNote') === null);
    expect(byTestId('sites.share.cloudflaredDownload')).toBeNull();
    // The button sits in the Share form: pressing it downloads, and never starts a share.
    expect(byTestId('sites.share.live')).toBeNull();
  });
});
