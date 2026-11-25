import type { ManagedRuntime, NativeService, Site } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import {
  installPercent,
  installText,
  megabytes,
  runtimeGroups,
  runtimeKey,
  runtimeRowId,
  runtimeUse,
} from '../composables/runtimes';
import { click, mountSites, openMenu, showSites, textOf, until, waitFor, type TestApp } from './helpers';

// The runtimes panel's rules (local sites Phase 3 plan §3.1): the rows grouped by kind in the contract's order with the
// newest first, sizes in megabytes, and how far an install is.

const runtime = (kind: ManagedRuntime['kind'], version: string): ManagedRuntime => ({
  kind,
  version,
  line: version.split('.')[0]!,
  size: 21_400_000,
  diskBytes: null,
  state: 'available',
  update: null,
  inUse: false,
  host: 'dl.static-php.dev',
  licence: 'PHP-3.01',
});

const t = (key: string, params?: Record<string, unknown>) =>
  `${key}${params ? ` ${JSON.stringify(params)}` : ''}`;

describe('the runtimes panel', () => {
  it('keys a runtime by kind and version, and names its row for the test ids', () => {
    expect(runtimeKey(runtime('php', '8.5.8'))).toBe('php@8.5.8');
    expect(runtimeRowId(runtime('php', '8.5.8'))).toBe('php-8.5.8');
  });

  it('groups by kind in the contract’s order, newest first, and leaves out empty kinds', () => {
    const groups = runtimeGroups([
      runtime('node', '22.21.1'),
      runtime('php', '8.4.23'),
      runtime('php', '8.10.0'),
      runtime('php', '8.5.8'),
    ]);
    expect(groups.map((group) => group.kind)).toEqual(['php', 'node']);
    expect(groups[0]!.rows.map((row) => row.version)).toEqual(['8.10.0', '8.5.8', '8.4.23']);
  });

  it('shows sizes in megabytes', () => {
    expect(megabytes(22_100_000, 'en')).toBe('22.1 MB');
    expect(megabytes(48_100_000, 'en')).toBe('48.1 MB');
  });

  it('puts the download at up to 90%, then each later step above it', () => {
    expect(installPercent({ step: 'download', received: 0, total: 0 })).toBe(0);
    expect(installPercent({ step: 'download', received: 50, total: 100 })).toBe(45);
    expect(installPercent({ step: 'download', received: 200, total: 100 })).toBe(90);
    expect(installPercent({ step: 'verify', received: 100, total: 100 })).toBe(92);
    expect(installPercent({ step: 'extract', received: 100, total: 100 })).toBe(96);
    expect(installPercent({ step: 'probe', received: 100, total: 100 })).toBe(99);
    expect(installText(t, { step: 'download', received: 25, total: 100 })).toBe(
      'sites.runtimes.step.download {"percent":25}',
    );
    expect(installText(t, { step: 'verify', received: 100, total: 100 })).toBe('sites.runtimes.step.verify');
  });
});

// Hunt 7: an installed runtime's In use names what uses it: the sites running on it, the native service built from it,
// the site a Cloudflare share runs for, and, for a PHP nothing else claims, a code run.
describe('runtimeUse', () => {
  const installed = (kind: ManagedRuntime['kind'], version: string): ManagedRuntime => ({
    ...runtime(kind, version),
    state: 'installed',
    inUse: true,
  });
  const site = (name: string, patch: Record<string, unknown>): Site =>
    ({
      name,
      php: { setting: '', runtime: null, problem: null },
      node: null,
      share: null,
      runtime: { state: 'running', processes: {} },
      ...patch,
    }) as unknown as Site;
  const managedPhp = (version: string) => ({
    setting: '',
    runtime: {
      binary: `/data/runtimes/php/${version}/php`,
      version,
      source: 'managed',
      wrapper: null,
      usable: true,
    },
    problem: null,
  });
  const service = (patch: Partial<NativeService>): NativeService =>
    ({
      id: 'postgres-18',
      kind: 'postgres',
      line: '18',
      version: '18.6.1',
      state: 'running',
      ...patch,
    }) as NativeService;

  it('names the sites running on a managed PHP, and leaves out stopped ones and other versions', () => {
    const sites = [
      site('shop', { php: managedPhp('8.4.23') }),
      site('blog', { php: managedPhp('8.4.23') }),
      site('stopped', { php: managedPhp('8.4.23'), runtime: { state: 'stopped', processes: {} } }),
      site('older', { php: managedPhp('8.3.32') }),
    ];
    expect(runtimeUse(t, installed('php', '8.4.23'), sites, [], 'en')).toBe(
      'sites.runtimes.usedBy {"names":"shop and blog"}',
    );
  });

  it('says a code run uses a PHP no running site uses', () => {
    expect(runtimeUse(t, installed('php', '8.4.23'), [], [], 'en')).toBe('sites.runtimes.usedByCode');
  });

  it('names the native service built from it, and the site a Cloudflare share runs for', () => {
    const postgres = runtimeUse(t, installed('postgres', '18.6.1'), [], [service({})], 'en');
    expect(postgres).toMatch(/^sites\.runtimes\.usedBy .*sites\.native\.name/);
    expect(
      runtimeUse(t, installed('postgres', '18.6.1'), [], [service({ version: '17.2' })], 'en'),
    ).toBeNull();
    const shared = site('shop', { share: { kind: 'cloudflare', state: 'on' } });
    expect(runtimeUse(t, installed('cloudflared', '2025.11.1'), [shared], [], 'en')).toBe(
      'sites.runtimes.usedBy {"names":"shop"}',
    );
  });

  it('says nothing for a runtime not in use', () => {
    expect(runtimeUse(t, { ...installed('php', '8.4.23'), inUse: false }, [], [], 'en')).toBeNull();
  });
});

describe('the runtimes panel', () => {
  let app: TestApp | null = null;
  afterEach(() => {
    app?.unmount();
    app = null;
  });

  it('names what uses a runtime under its In use', async () => {
    app = await mountSites();
    await showSites(app);
    await openMenu('sites.sidebar.more');
    await click('sites.runtimes.open');
    // Postgres 18 runs as the scenario's native service.
    await until(() => textOf('sites.runtimes.row.postgres-18.6.1.usedBy') !== '');
    expect(textOf('sites.runtimes.row.postgres-18.6.1.usedBy')).toBe('Used by PostgreSQL 18');
  });

  // Hunt 7: the check is said once, the same at the top and in the footer.
  it('says when the SHA-256 is checked in one statement, at the top and in the footer', async () => {
    app = await mountSites();
    await showSites(app);
    await openMenu('sites.sidebar.more');
    await click('sites.runtimes.open');
    const footer = await waitFor('sites.runtimes.checked');
    const statement = footer.textContent?.trim() ?? '';
    expect(statement).toMatch(/SHA-256 it ships with before anything is unpacked\.$/);
    const top = document.querySelector(
      '[data-testid="sites.runtimes.panel"] [data-slot="dialog-description"]',
    );
    expect(top?.textContent?.trim().endsWith(statement)).toBe(true);
  });
});
