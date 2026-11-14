import { appletName, brand } from '@suite/brand';
import type { LedgerEntry, PreloadApi, SuiteError } from '@suite/contracts';
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';
import { SHELL_KEY } from '#app/shell/use-shell';
import NetworkSection from '../components/NetworkSection.vue';
import { groupLedger, ownerLink, ownerOf } from '../composables/ledger';
import catalog from '../locales/en.json';

// Settings → Network (suite principles §3.4): the ledger grouped by applet, who configured each host, whether it's
// allowed now, a jump to its owner, Refresh and Export; and the error block's way there from EGRESS_DENIED.

// The section tests mount every feature there is and load the section lazily: in a busy full run that takes longer
// than Vitest's 5 s default and the harness's 2 s wait (as the settings coverage test does).
vi.setConfig({ testTimeout: 30_000 });
const WAIT_MS = 10_000;

const row = (overrides: Partial<LedgerEntry> = {}): LedgerEntry => ({
  host: 'db.example.com',
  port: 5432,
  protocol: 'tcp',
  applet: 'database',
  reason: 'database',
  source: { kind: 'connection', id: 'c1' },
  sourceName: 'shop-prod',
  firstSeen: '2026-10-01T09:00:00.000Z',
  lastUsed: '2026-10-14T09:00:00.000Z',
  count: 3,
  blocked: 0,
  allowed: true,
  ...overrides,
});

describe('groupLedger', () => {
  it('groups by applet in switcher order, {brand} last, hosts sorted in each', () => {
    const groups = groupLedger([
      row({ applet: 'shell', host: 'github.com', source: { kind: 'update' }, sourceName: null }),
      row({ applet: 'code', host: 'php.example.com' }),
      row({ host: 'z.example.com' }),
      row({ host: 'a.example.com' }),
      row({ applet: 'core', host: 'core.example.com' }),
    ]);
    expect(groups.map((group) => [group.label, group.rows.map((r) => r.host)])).toEqual([
      [appletName('database'), ['a.example.com', 'z.example.com']],
      [appletName('code'), ['php.example.com']],
      [brand.name, ['core.example.com', 'github.com']],
    ]);
    expect(groups.map((group) => group.id)).toEqual(['database', 'code', 'suite']);
  });

  it('names an applet brand.json doesn’t know by its id, after the known ones', () => {
    const groups = groupLedger([row({ applet: 'labs' }), row({ applet: 'code' })]);
    expect(groups.map((group) => group.label)).toEqual([appletName('code'), 'labs']);
  });
});

describe('ownerOf', () => {
  it('words each kind of owner, and says when it is gone', () => {
    const cases: [Partial<LedgerEntry>, string][] = [
      [{}, 'connection'],
      [{ sourceName: null }, 'connectionGone'],
      [{ source: { kind: 'connection', id: 'draft:0191' }, sourceName: null }, 'draft'],
      [{ source: { kind: 'server', id: 's1' }, sourceName: 'web-1' }, 'server'],
      [{ source: { kind: 'server', id: 's1' }, sourceName: null }, 'serverGone'],
      [{ source: { kind: 'update' }, sourceName: null }, 'update'],
      [{ source: { kind: 'download', jobId: 'j1' }, sourceName: null }, 'download'],
      [{ source: { kind: 'site', id: 'site-1' }, sourceName: 'feature-x' }, 'site'],
      [{ source: { kind: 'site', id: 'site-1' }, sourceName: null }, 'siteGone'],
    ];
    for (const [overrides, key] of cases) expect(ownerOf(row(overrides)).key, key).toBe(key);
  });

  it('words a registry row "Driver registry", and opens Settings → Drivers (WP 5.2)', () => {
    const registry = row({ source: { kind: 'registry', id: 'raw.githubusercontent.com' }, sourceName: null });
    expect(ownerOf(registry).key).toBe('registry');
    expect(catalog.network.owner.registry).toBe('Driver registry');
    expect(ownerLink(registry)).toEqual({ command: 'settings.open', args: { section: 'drivers' } });
  });

  it('words a data feed row by what it fetches (monitor applet design §4.15, 2.59.0)', () => {
    const feed = row({ source: { kind: 'feed', id: 'osv' }, sourceName: null, applet: 'monitor' });
    expect(ownerOf(feed).key).toBe('feed');
    expect(catalog.network.owner.feed).toBe('Vulnerability and end-of-life data');
  });
});

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app?.el.remove();
  app = null;
});

async function openNetwork(preload: PreloadApi | null = null): Promise<TestApp> {
  app = await mountTestApp({ features: discoverFeatures(), catalogs: discoverFeatureLocales(), preload });
  await app.shell.commands.execute('settings.open', { section: 'network' });
  await waitFor('network.section', WAIT_MS);
  const started = Date.now();
  while (
    Date.now() - started < WAIT_MS &&
    document.querySelectorAll('[data-testid="network.row"]').length === 0
  )
    await settle(10);
  return app;
}

const rows = () =>
  [...document.querySelectorAll<HTMLElement>('[data-testid="network.row"]')].map(
    (el) => el.textContent ?? '',
  );

describe('the Network section', () => {
  it('lists the ledger by applet with each host, its reason, its owner and whether it is allowed', async () => {
    await openNetwork();
    expect(byTestId('network.group.database')?.textContent).toContain(appletName('database'));
    expect(byTestId('network.group.suite')?.textContent).toContain(brand.name);
    const text = rows();
    expect(text).toHaveLength(3);
    expect(text[0]).toContain('bastion.eu.example.com:22');
    expect(text[0]).toContain(catalog.network.reason.ssh);
    expect(text[0]).toContain('Connection prod-eu');
    expect(text[0]).toContain(catalog.network.allowed);
    expect(document.querySelector('[data-testid="network.row.status"]')?.getAttribute('data-tone')).toBe(
      'success',
    );
    expect(text[2]).toContain('github.com:443');
    expect(text[2]).toContain(catalog.network.owner.update);
  });

  it('counts the hosts this week and the blocked ones in stat tiles (Settings v2, board SetNetwork)', async () => {
    await openNetwork();
    const hosts = byTestId('network.stat.hosts');
    expect(hosts?.querySelector('[data-slot="stat-tile-label"]')?.textContent).toBe('Hosts this week');
    expect(
      byTestId('network.stat.blocked')?.querySelector('[data-slot="stat-tile-value"]')?.textContent,
    ).toBe('0');
    // Each applet's hosts are a list card.
    expect(byTestId('network.group.database')?.getAttribute('data-slot')).toBe('list-card');
  });

  it('shows a deleted connection’s host as no longer allowed after Refresh', async () => {
    const opened = await openNetwork();
    await opened.mock
      .createClient({ windowId: 'other' })
      .connections.delete({ id: CONNECTION_IDS.stagingShop });
    byTestId('network.refresh')?.click();
    const started = Date.now();
    while (Date.now() - started < WAIT_MS && !rows()[1]?.includes(catalog.network.notAllowed))
      await settle(10);
    expect(rows()[1]).toContain(catalog.network.owner.connectionGone);
    expect(rows()[1]).toContain(catalog.network.notAllowed);
    expect(
      document.querySelectorAll('[data-testid="network.row.status"]')[1]?.getAttribute('data-tone'),
    ).toBe('danger');
  });

  it('opens the update check’s owner: the General section', async () => {
    await openNetwork();
    const open = document.querySelectorAll<HTMLElement>('[data-testid="network.row.open"]');
    // prod-eu's and staging-shop's rows open their connection; the update check's opens General.
    expect(open).toHaveLength(3);
    open[2]?.click();
    await waitFor('settings.section.general', WAIT_MS);
  });

  it('exports the ledger to the file the user picked', async () => {
    const saved: unknown[] = [];
    const preload = electronPreload((opts) => {
      saved.push(opts);
      return Promise.resolve('/tmp/network-ledger.json');
    });
    const opened = await openNetwork(preload);
    byTestId('network.export')?.click();
    const started = Date.now();
    while (Date.now() - started < 2000 && !opened.mock.state.files.has('/tmp/network-ledger.json'))
      await settle(10);
    expect(opened.mock.state.files.has('/tmp/network-ledger.json')).toBe(true);
    expect(saved).toEqual([expect.objectContaining({ defaultPath: 'network-ledger.json', grant: true })]);
  });
});

// WP 5.19 plan §3.7: a cloud tunnel's expected hosts, and sites' share tunnels, are ledger rows with reason `tunnel`.
describe('the Network section’s reasons', () => {
  it('words the tunnel reason', async () => {
    const tunnelRow = row({
      host: 'ssm.eu-west-1.amazonaws.com',
      port: 443,
      protocol: 'https',
      reason: 'tunnel',
    });
    const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: catalog } });
    const shell = {
      core: { client: { egress: { ledger: () => Promise.resolve([tunnelRow]) } } },
      registry: { settingsSections: [], applets: [] },
      featureContext: {
        commands: { execute: vi.fn(), exists: () => false },
        platform: { isElectron: false },
      },
    };
    const wrapper = mount(NetworkSection, {
      global: { plugins: [i18n], provide: { [SHELL_KEY as symbol]: shell } },
    });
    await settle();
    expect(catalog.network.reason.tunnel).toBe('Tunnel');
    const text = wrapper.findAll('[data-testid="network.row"]').map((el) => el.text());
    expect(text).toEqual([expect.stringContaining('ssm.eu-west-1.amazonaws.com:443')]);
    expect(text[0]).toContain(catalog.network.reason.tunnel);
    wrapper.unmount();
  });
});

describe('ErrorBlock', () => {
  const error = (code: SuiteError['code']): SuiteError => ({
    code,
    message: 'blocked',
    retryable: false,
    ...(code === 'EGRESS_DENIED'
      ? { data: { host: 'x.example.com', port: 443, applet: 'database', reason: 'database' } }
      : {}),
  });

  function mountBlock(code: SuiteError['code']) {
    const execute = vi.fn(() => Promise.resolve());
    const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: catalog } });
    const shell = {
      featureContext: { commands: { execute, exists: () => true } },
      platform: { clipboard: { writeText: () => Promise.resolve() } },
    };
    const wrapper = mount(ErrorBlock, {
      props: { error: error(code) },
      global: { plugins: [i18n], provide: { [SHELL_KEY as symbol]: shell } },
    });
    return { wrapper, execute };
  }

  it('offers the Network ledger for EGRESS_DENIED, opening Settings there', async () => {
    const { wrapper, execute } = mountBlock('EGRESS_DENIED');
    const button = wrapper.get('[data-testid="shared.errorBlock.openLedger"]');
    expect(button.text()).toBe(catalog.network.openLedger);
    await button.trigger('click');
    expect(execute).toHaveBeenCalledWith('settings.open', { section: 'network' });
    wrapper.unmount();
  });

  it('offers nothing of the kind for other errors', () => {
    const { wrapper } = mountBlock('CONNECTION_REFUSED');
    expect(wrapper.find('[data-testid="shared.errorBlock.openLedger"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

/** A preload whose saveFile answers with `saveFile`; enough of the rest for the app to start. */
function electronPreload(saveFile: PreloadApi['dialogs']['saveFile']): PreloadApi {
  const nothing = () => () => undefined;
  return {
    platform: 'linux',
    versions: { app: '0', electron: '0', chrome: '0', node: '0' },
    windowId: 'w-test',
    isTestBuild: true,
    connectCore: () => Promise.reject(new Error('unused')),
    onCoreRestart: nothing,
    dialogs: { openFile: () => Promise.resolve(null), saveFile, openDirectory: () => Promise.resolve(null) },
    shell: { openExternal: () => Promise.resolve(), showItemInFolder: () => undefined },
    menu: { setModel: () => undefined, onCommand: nothing },
    window: {
      setAccent: () => undefined,
      setBackground: () => undefined,
      setTitle: () => undefined,
      newWindow: () => undefined,
      close: () => undefined,
      onOpenRequest: nothing,
    },
  };
}
