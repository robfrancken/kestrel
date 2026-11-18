import type { DriverInfo } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  allEngines,
  byTestId,
  click,
  key,
  mountConnections,
  overrideCore,
  settle,
  waitFor,
  watchRequests,
  type TestApp,
} from './helpers';

// WP 5.1 PR 4: an external driver that can't be connected stays in the engine picker, disabled, with why: its reason,
// named by the app, then the core's message, as plain text.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const MESSAGE = 'Legacy X speaks protocol <b>2.0</b>; this version speaks 1.0.';

/** The externalDrivers scenario, with legacy-x's message holding markup. */
async function mountWithExternalDrivers(): Promise<TestApp> {
  const mounted = await mountConnections({ scenario: 'externalDrivers' });
  const listed = await mounted.shell.featureContext.core.drivers.list();
  overrideCore(mounted, {
    'drivers.list': () =>
      listed.map((driver): DriverInfo =>
        driver.unavailable ? { ...driver, unavailable: { ...driver.unavailable, message: MESSAGE } } : driver,
      ),
  });
  await click('connections.welcome.new');
  await waitFor('connections.form.body');
  await allEngines();
  return mounted;
}

const engine = (id: string): HTMLElement => {
  const el = byTestId(`connections.form.engine.${id}`);
  if (!el) throw new Error(`No engine ${id}`);
  return el;
};

describe('+N more', () => {
  it('keeps the four common engines where they were and appends the rest', async () => {
    app = await mountConnections({ scenario: 'externalDrivers' });
    await click('connections.welcome.new');
    await waitFor('connections.form.body');
    const engines = (): string[] =>
      [...document.querySelectorAll('[data-testid^="connections.form.engine."][role="radio"]')].map(
        (el) => el.getAttribute('data-testid')?.slice('connections.form.engine.'.length) ?? '',
      );
    const before = engines();
    expect([...before].sort()).toEqual(['mariadb', 'mysql', 'postgres', 'sqlite']);
    await allEngines();
    const after = engines();
    expect(after.slice(0, 4)).toEqual(before);
    expect(after.length).toBeGreaterThan(4);
  });
});

describe('unavailable drivers in the engine picker', () => {
  it('offers csv, and shows legacy-x disabled with its reason and message as plain text', async () => {
    app = await mountWithExternalDrivers();
    expect(engine('csv').hasAttribute('disabled')).toBe(false);
    expect(engine('legacy-x').hasAttribute('disabled')).toBe(true);
    const reason = byTestId('connections.form.engine.legacy-x.unavailable');
    expect(reason?.textContent).toContain('Speaks an unsupported protocol');
    expect(reason?.textContent).toContain(MESSAGE);
    expect(reason?.querySelector('b')).toBeNull();
    expect(byTestId('connections.form.engine.csv.unavailable')).toBeNull();
  });

  it("can't be chosen by click", async () => {
    app = await mountWithExternalDrivers();
    engine('legacy-x').click();
    await settle();
    expect(engine('legacy-x').getAttribute('aria-checked')).toBe('false');
    expect(engine('postgres').getAttribute('aria-checked')).toBe('true');
  });

  it('is skipped by the arrow keys', async () => {
    app = await mountWithExternalDrivers();
    const radios = (): HTMLElement[] => [
      ...document.querySelectorAll<HTMLElement>('[role="radio"][data-testid^="connections.form.engine."]'),
    ];
    const order = radios().map((el) => el.dataset['testid']);
    // legacy-x comes right after csv and is the last engine, so the arrows step over it, wrapping around.
    expect(order.slice(-2)).toEqual(['connections.form.engine.csv', 'connections.form.engine.legacy-x']);
    await click('connections.form.engine.csv');
    key(engine('csv'), 'ArrowRight');
    await settle();
    expect(radios()[0]?.getAttribute('aria-checked')).toBe('true');
    expect(engine('legacy-x').getAttribute('aria-checked')).toBe('false');
    const first = radios()[0];
    if (!first) throw new Error('No engines');
    key(first, 'ArrowLeft');
    await settle();
    expect(engine('csv').getAttribute('aria-checked')).toBe('true');
  });
});

// WP 5.2 PR 6 (PLUG-7): the picker links to Settings → Drivers, and neither it nor the form contacts the registry.
describe('Get more drivers', () => {
  it('opens Settings → Drivers', async () => {
    app = await mountConnections();
    const requests = watchRequests(app);
    await click('connections.welcome.new');
    await waitFor('connections.form.body');
    await allEngines();
    const execute = vi.spyOn(app.shell.featureContext.commands, 'execute').mockResolvedValue(undefined);
    await click('connections.form.engine.getMore');
    expect(execute).toHaveBeenCalledWith('settings.open', { section: 'drivers' });
    expect(requests.filter((r) => r.method.startsWith('plugins.'))).toEqual([]);
  });

  it('words the untrusted and revoked reasons', async () => {
    app = await mountConnections({ scenario: 'externalDrivers' });
    const listed = await app.shell.featureContext.core.drivers.list();
    let reason: 'untrusted' | 'revoked' = 'untrusted';
    overrideCore(app, {
      'drivers.list': () =>
        listed.map((driver): DriverInfo =>
          driver.unavailable ? { ...driver, unavailable: { reason, message: 'Core words.' } } : driver,
        ),
    });
    await click('connections.welcome.new');
    await waitFor('connections.form.body');
    await allEngines();
    expect(byTestId('connections.form.engine.legacy-x.unavailable')?.textContent).toContain(
      'Not installed through',
    );
    await click('connections.form.cancel');
    reason = 'revoked';
    await click('connections.welcome.new');
    await waitFor('connections.form.body');
    await allEngines();
    expect(byTestId('connections.form.engine.legacy-x.unavailable')?.textContent).toContain('Revoked');
  });
});
