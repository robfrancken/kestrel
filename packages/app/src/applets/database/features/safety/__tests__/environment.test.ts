import { withBrand } from '@suite/brand';
import { afterEach, describe, expect, it, vi } from 'vitest';

import databaseApplet from '#app/applets/database/applet';
import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { labsApplet, labsCatalog, labsFeature } from '#app/shell/__tests__/fixtures/labs';
import feature from '../feature';
import catalog from '../locales/en.json';
import { openAccepting } from './fixtures/open';

// WP 2.6 item 3 and 4: the status-bar environment badge and the window title suffix (acceptance criterion 4).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const product = withBrand('{brand} {applet.database}');

async function mountSafety(withLabs = false): Promise<TestApp> {
  app = await mountTestApp({
    features: withLabs ? [{ feature, applet: 'database' }, labsFeature] : [{ feature, applet: 'database' }],
    catalogs: withLabs ? [catalog, labsCatalog] : [catalog],
    ...(withLabs ? { applets: [databaseApplet, labsApplet] } : {}),
  });
  await settle(10);
  return app;
}

async function open(a: TestApp, id: string): Promise<void> {
  await openAccepting(a, id);
  await settle(10);
}

describe('environment badge', () => {
  it('is the red production pill and reads PRODUCTION on production', async () => {
    const a = await mountSafety();
    await open(a, CONNECTION_IDS.prodEu);
    const badge = await waitFor('safety.environment.badge');
    expect(badge.textContent?.trim()).toBe('PRODUCTION');
    expect(badge.dataset['emphasis']).toBe('production');
    expect(badge.getAttribute('style')).toContain('background-color: var(--env-production-soft)');
    expect(badge.getAttribute('style')).toContain('color: var(--env-production-text)');
    expect(
      badge.querySelector('[data-testid="shared.environmentBadge.dot"]')?.getAttribute('style'),
    ).toContain('var(--env-production)');
    expect(badge.title).not.toBe('');
  });

  it('names other environments in their pill', async () => {
    const a = await mountSafety();
    await open(a, CONNECTION_IDS.stagingShop);
    const badge = await waitFor('safety.environment.badge');
    expect(badge.textContent?.trim()).toBe('Staging');
    expect(badge.dataset['emphasis']).toBeUndefined();
    expect(badge.getAttribute('style')).toContain('var(--env-staging-soft)');
  });

  it('dots a quiet environment in the connection colour, but never staging or production', async () => {
    const a = await mountSafety();
    const recolour = async (id: string, color: string): Promise<void> => {
      const config = a.shell.connections.byId(id);
      if (!config) throw new Error('fixture connection missing');
      const { storedSecrets: _s, createdAt: _c, updatedAt: _u, lastUsedAt: _l, ...draft } = config;
      void [_s, _c, _u, _l];
      a.shell.connections.upsert(await a.shell.core.client.connections.save({ draft: { ...draft, color } }));
    };
    await recolour(CONNECTION_IDS.devMaria, '#ffff00');
    await open(a, CONNECTION_IDS.devMaria);
    const quiet = await waitFor('safety.environment.badge');
    expect(quiet.querySelector('[data-testid="shared.environmentBadge.dot"]')?.getAttribute('style')).toMatch(
      /#ffff00|rgb\(255, 255, 0\)/,
    );
    await recolour(CONNECTION_IDS.stagingShop, '#7c3aed');
    await open(a, CONNECTION_IDS.stagingShop);
    await settle(10);
    const loud = await waitFor('safety.environment.badge');
    expect(
      loud.querySelector('[data-testid="shared.environmentBadge.dot"]')?.getAttribute('style'),
    ).toContain('var(--env-staging)');
    // Review Focus 3: production stays the red pill whatever the connection colour.
    await recolour(CONNECTION_IDS.prodEu, '#00ff00');
    await open(a, CONNECTION_IDS.prodEu);
    await settle(10);
    const production = await waitFor('safety.environment.badge');
    expect(production.dataset['emphasis']).toBe('production');
    expect(production.getAttribute('style')).toContain('var(--env-production-soft)');
    expect(
      production.querySelector('[data-testid="shared.environmentBadge.dot"]')?.getAttribute('style'),
    ).toContain('var(--env-production)');
  });

  it('is absent without an active connection', async () => {
    await mountSafety();
    expect(byTestId('safety.environment.badge')).toBeNull();
  });
});

describe('window title', () => {
  it('says production, through the platform', async () => {
    const a = await mountSafety();
    const setTitle = vi.spyOn(a.shell.platform, 'setTitle');
    await open(a, CONNECTION_IDS.prodEu);
    expect(document.title).toBe(`prod-eu — ${product} — production`);
    expect(setTitle).toHaveBeenLastCalledWith(`prod-eu — ${product} — production`);
  });

  it('says read-only at readOnly', async () => {
    const a = await mountSafety();
    await open(a, CONNECTION_IDS.stagingShop);
    expect(document.title).toBe(`staging-shop — ${product}`);
    await a.shell.commands.execute('safety.changeLevel', { level: 'readOnly' });
    await settle(10);
    expect(document.title).toBe(`staging-shop — ${product} (read-only)`);
  });

  it('follows connection switches and closing', async () => {
    const a = await mountSafety();
    // The window opens on Home, which names only the product (hunt 5, F2).
    expect(document.title).toBe(withBrand('{brand}'));
    await open(a, CONNECTION_IDS.prodEu);
    await open(a, CONNECTION_IDS.localSqlite);
    expect(document.title).toBe(`local.sqlite — ${product}`);
    a.shell.workspace.setActiveConnection(CONNECTION_IDS.prodEu);
    await settle();
    expect(document.title).toBe(`prod-eu — ${product} — production`);
    a.shell.workspace.setActiveConnection(null);
    await settle();
    expect(document.title).toBe(product);
  });

  it('follows applet switches', async () => {
    const a = await mountSafety(true);
    await open(a, CONNECTION_IDS.prodEu);
    a.shell.workspace.setActiveApplet('labs');
    await settle();
    expect(document.title).toBe(withBrand('{brand}'));
    a.shell.workspace.setActiveApplet('database');
    await settle();
    expect(document.title).toBe(`prod-eu — ${product} — production`);
  });

  // Hunt 5, F2: Home said "{brand} {applet.database}" when the database applet was behind it.
  it('names only the product while Home or a page covers the applet', async () => {
    const a = await mountSafety();
    await open(a, CONNECTION_IDS.prodEu);
    a.shell.workspace.home = true;
    await settle();
    expect(document.title).toBe(withBrand('{brand}'));
    a.shell.workspace.home = false;
    a.shell.workspace.page = { id: 'settings', params: null };
    await settle();
    expect(document.title).toBe(withBrand('{brand}'));
    a.shell.workspace.page = null;
    await settle();
    expect(document.title).toBe(`prod-eu — ${product} — production`);
  });
});
