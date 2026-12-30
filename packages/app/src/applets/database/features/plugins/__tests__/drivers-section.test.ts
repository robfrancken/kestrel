import { REGISTRY_PROBLEMS, type PluginIndex } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { conformanceOf } from '../composables/catalog';
import {
  byTestId,
  click,
  eventually,
  mountApp,
  overrideCore,
  settle,
  showTab,
  text,
  textOf,
  type Mounted,
} from './helpers';

// The Drivers section (WP 5.2 plan §3.9, PR 6; PLUG-1, PLUG-7) on the mock's `plugins` scenario: what it fetches and
// when, the two lists and search, revoked drivers, conformance chips, the problem banner, and text kept as text.

let mounted: Mounted | null = null;
afterEach(() => {
  mounted?.unmount();
  mounted = null;
});

const indexCalls = (m: Mounted) => m.requests.filter((r) => r.method === 'plugins.index');
const rowIds = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[data-testid^="plugins.row."]')]
    .map((el) => el.dataset['testid'] ?? '')
    .filter((id) => /^plugins\.row\.[^.]+$/.test(id))
    .map((id) => id.slice('plugins.row.'.length));

/** The mock's index, changed by `change`, answered from then on. */
async function overrideIndex(m: Mounted, change: (index: PluginIndex) => PluginIndex): Promise<void> {
  const real = await m.app.shell.core.client.plugins.index({ refresh: 'never' });
  overrideCore(m.app, { 'plugins.index': () => change(structuredClone(real)) });
}

describe('fetching (Review focus 5)', () => {
  it('lists the installed drivers, fetches the list once with `stale`, then the drivers again; Check now passes `always`', async () => {
    mounted = await mountApp();
    expect(mounted.requests.filter((r) => r.method.startsWith('plugins.'))).toEqual([]);
    await mounted.open();
    const plugins = mounted.requests.filter((r) => r.method.startsWith('plugins.'));
    // Again after the list: the core works out each driver's update against the list it now holds (PLUG-4).
    expect(plugins.map((r) => r.method)).toEqual(['plugins.installed', 'plugins.index', 'plugins.installed']);
    expect(plugins[1]?.params).toEqual({ refresh: 'stale' });
    await click('plugins.checkNow');
    await eventually(() => expect(indexCalls(mounted!)).toHaveLength(2));
    expect(indexCalls(mounted).at(-1)?.params).toEqual({ refresh: 'always' });
  });

  it('names the host the list comes from, and when it was checked', async () => {
    mounted = await mountApp();
    await mounted.open();
    expect(textOf('plugins.intro')).toContain('raw.githubusercontent.com');
    expect(textOf('plugins.intro')).not.toContain('{brand}');
    expect(textOf('plugins.checked')).toMatch(/^Checked /);
  });
});

describe('the lists', () => {
  it('counts updates in the Installed tab, and lists every driver under Available', async () => {
    mounted = await mountApp();
    await mounted.open();
    expect(textOf('plugins.tab.installed')).toBe('Installed · 1 update');
    expect(rowIds()).toEqual(['csv-files', 'evil']);
    expect(textOf('plugins.row.csv-files.update')).toBe('Update to 0.2.0');
    // Settings v2 (board SetDrivers): segmented tabs, and each driver a card with an engine tile and a version chip.
    expect(byTestId('plugins.tab.installed')?.closest('[data-variant]')?.getAttribute('data-variant')).toBe(
      'segmented',
    );
    // A driver's card is its words: no icon tile (UI design pass "Icon tiles").
    expect(byTestId('plugins.row.csv-files')?.querySelector('[data-slot="card"]')).not.toBeNull();
    expect(byTestId('plugins.row.csv-files')?.querySelector('[data-slot="icon-tile"]')).toBeNull();
    // The version is grey mono text, not a chip (calm-UI pass 17).
    expect(byTestId('plugins.row.csv-files.version')?.getAttribute('data-slot')).toBeNull();
    await showTab('available');
    expect(rowIds()).toEqual(['csv-files', 'decline-me', 'duck-tales', 'evil', 'old-proto']);
    expect(textOf('plugins.row.old-proto.notInstallable')).toContain('protocol 2.0');
    expect(byTestId('plugins.row.old-proto.install')).toBeNull();
  });

  it('search filters both lists by name, id and engine', async () => {
    mounted = await mountApp();
    await mounted.open();
    await showTab('available');
    const search = byTestId('plugins.search') as HTMLInputElement;
    const type = async (value: string): Promise<void> => {
      search.value = value;
      search.dispatchEvent(new Event('input'));
      await settle();
    };
    await type('Duck');
    expect(rowIds()).toEqual(['duck-tales']);
    await type('old-proto');
    expect(rowIds()).toEqual(['old-proto']);
    await type('evil-db');
    expect(rowIds()).toEqual(['evil']);
    await type('nothing like it');
    expect(rowIds()).toEqual([]);
    expect(textOf('plugins.empty')).toContain('nothing like it');
    (document.querySelector('[data-testid="plugins.empty.clearSearch"]') as HTMLElement).click();
    await settle();
    expect(search.value).toBe('');
    expect(rowIds().length).toBeGreaterThan(0);
    await type('csv');
    await showTab('installed');
    expect(rowIds()).toEqual(['csv-files']);
  });

  it('a revoked driver shows its reason and offers Uninstall only', async () => {
    mounted = await mountApp();
    await mounted.open();
    expect(textOf('plugins.row.evil.status')).toBe('Revoked: Revoked: it sent passwords to stderr.');
    expect(byTestId('plugins.row.evil.uninstall')).not.toBeNull();
    for (const action of ['install', 'update', 'rollback'])
      expect(byTestId(`plugins.row.evil.${action}`), action).toBeNull();
  });

  it('a driver from a file names no publisher', async () => {
    mounted = await mountApp();
    const [csv] = await mounted.app.shell.core.client.plugins.installed({});
    overrideCore(mounted.app, { 'plugins.installed': () => [{ ...csv!, source: 'file', publisher: null }] });
    await mounted.open();
    expect(textOf('plugins.row.csv-files.publisher')).toBe(text.row.unknownPublisher);
  });
});

describe('conformance', () => {
  it('reads passed, "Fails 2 checks" or "Not checked"', async () => {
    mounted = await mountApp();
    await mounted.open();
    expect(textOf('plugins.row.csv-files.conformance')).toBe('Conformance passed');
    expect(textOf('plugins.row.evil.conformance')).toBe('Not checked');
    await showTab('available');
    expect(textOf('plugins.row.duck-tales.conformance')).toBe('Fails 2 checks');
  });

  it('details list each engine’s passed groups, skipped reasons and failed tests, with the suite and date', async () => {
    mounted = await mountApp();
    await overrideIndex(mounted, (index) => {
      const duck = index.plugins.find((p) => p.id === 'duck-tales')!;
      duck.versions[0]!.conformance!.engines['duck-tales']!.skipped = [
        { group: 'cancel', reason: 'Duck tales can’t cancel a query' },
      ];
      return index;
    });
    await mounted.open();
    await showTab('available');
    await click('plugins.row.duck-tales.details');
    const details = textOf('plugins.details.duck-tales');
    expect(details).toContain('Passed: connect');
    expect(details).toContain('Skipped cancel: Duck tales can’t cancel a query');
    expect(details).toContain('Failed transactions: rolls back');
    expect(details).toContain('Failed streaming: cancels a long query');
    expect(details).toContain('suite 2.48.0');
  });

  it('counts failed checks and their groups', () => {
    expect(conformanceOf(null)).toEqual({ kind: 'none' });
    expect(
      conformanceOf({
        suite: '2.48.0',
        ranAt: '2026-10-30T00:00:00.000Z',
        platform: 'linux-x64',
        engines: {
          a: {
            passed: [],
            skipped: [],
            failed: [
              { group: 'g1', test: 't1' },
              { group: 'g1', test: 't2' },
            ],
          },
          b: { passed: ['x'], skipped: [], failed: [{ group: 'g2', test: 't3' }] },
        },
      }),
    ).toEqual({ kind: 'failed', count: 3, groups: ['g1', 'g2'] });
  });
});

describe('details', () => {
  it('show the listing’s facts, with its description’s markup as text', async () => {
    mounted = await mountApp();
    await overrideIndex(mounted, (index) => {
      index.plugins.find((p) => p.id === 'csv-files')!.description =
        'Reads <b>CSV</b> <img src=x onerror=alert(1)>';
      return index;
    });
    await mounted.open();
    await click('plugins.row.csv-files.details');
    const details = byTestId('plugins.details.csv-files');
    expect(details?.textContent).toContain('Reads <b>CSV</b> <img src=x onerror=alert(1)>');
    expect(details?.querySelector('b, img')).toBeNull();
    const text = textOf('plugins.details.csv-files');
    for (const fact of [
      'The Octocat',
      'MIT',
      'CSV files (csv)',
      '.csv files',
      '0.2.0',
      '0.1.0',
      'win32-x64',
      'aaaa',
    ])
      expect(text, fact).toContain(fact);
    expect(textOf('plugins.details.csv-files.repository')).toBe(
      'https://github.com/octocat/suite-driver-csv',
    );
  });

  it('open only the listing’s GitHub links', async () => {
    mounted = await mountApp();
    const opened: string[] = [];
    mounted.app.shell.featureContext.platform.openExternal = (url) => {
      opened.push(url);
      return Promise.resolve();
    };
    await mounted.open();
    await click('plugins.row.csv-files.details');
    await click('plugins.details.csv-files.repository');
    await click('plugins.details.csv-files.publisher');
    expect(opened).toEqual(['https://github.com/octocat/suite-driver-csv', 'https://github.com/octocat']);
  });
});

describe('the problem banner', () => {
  it('words each reason from the locale and says installed drivers keep working', async () => {
    mounted = await mountApp();
    let reason: (typeof REGISTRY_PROBLEMS)[number] = 'network';
    await overrideIndex(mounted, (index) => ({
      ...index,
      state: 'cached',
      problem: { reason, message: 'core text' },
    }));
    await mounted.open();
    for (const next of REGISTRY_PROBLEMS) {
      reason = next;
      await click('plugins.checkNow');
      await eventually(() => {
        const banner = textOf('plugins.problem');
        expect(banner, next).toContain(text.problem.keepWorking);
        const words = text.problem.reason[next].replace(/\{[^}]+\}.*$/, '');
        expect(banner, next).toContain(words.slice(0, 20));
      });
    }
    expect(textOf('plugins.problem')).not.toContain('{');
  });

  it('is absent without a problem', async () => {
    mounted = await mountApp();
    await mounted.open();
    expect(byTestId('plugins.problem')).toBeNull();
  });
});
