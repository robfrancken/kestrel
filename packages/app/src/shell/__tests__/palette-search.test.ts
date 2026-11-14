import { File } from '@lucide/vue';
import { afterEach, describe, expect, it } from 'vitest';

import { PROJECT_IDS } from '@suite/mock-core/testing';

import { defineFeature } from '../types';
import { byTestId, mountTestApp, settle, waitFor, type TestApp } from './harness';

// UI design pass principle 9 (UI-19; board ShellPalette): Search finds the things features register by name. The
// window's Project's come under Go to, first; the rest under In other projects, with their Project and "Switches
// project", and choosing one switches the window's Project before it opens. A query starting with ">" lists commands
// only. Since #865 the switch looks the Project up first and stays put for one that isn't there, so the thing belongs
// to the mock's shop, which the `projects` scenario holds.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const SHOP = PROJECT_IDS.shop;

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) await settle(10);
  expect(check()).toBe(true);
}
const calls: string[] = [];

const searchFixture = defineFeature({
  id: 'search-fixture',
  commands: [
    {
      id: 'projects.switch',
      title: 'fixture.hello',
      palette: false,
      run: (args) => {
        calls.push(`switch:${String((args as { projectId: string | null }).projectId)}`);
      },
    },
  ],
  setup(ctx) {
    return ctx.search.source({
      id: 'fixture.things',
      applet: 'database',
      icon: File,
      items: () =>
        Promise.resolve([
          { id: 'loose', title: 'orders-loose', projectIds: [], open: () => void calls.push('open:loose') },
          { id: 'shop', title: 'orders-shop', projectIds: [SHOP], open: () => void calls.push('open:shop') },
        ]),
    });
  },
});

async function open(target: TestApp, query: string): Promise<void> {
  target.shell.palette.value = true;
  await settle();
  const input = byTestId('shell.palette.input') as HTMLInputElement;
  input.value = query;
  input.dispatchEvent(new Event('input'));
  await settle();
}

const groupOf = (testId: string): string | null =>
  byTestId(testId)?.closest('[role="group"]')?.getAttribute('aria-label') ?? null;

describe('Search in the palette', () => {
  it('lists the window’s Project’s things under Go to and the others under In other projects', async () => {
    calls.length = 0;
    app = await mountTestApp({ features: [{ feature: searchFixture, applet: null }] });
    await open(app, 'orders');
    await waitFor('shell.palette.goTo.fixture.things.loose');
    // No Project is open: what belongs to none is here, the shop's is elsewhere.
    expect(groupOf('shell.palette.goTo.fixture.things.loose')).toBe('Go to');
    expect(groupOf('shell.palette.elsewhere.fixture.things.shop')).toBe('In other projects');
    expect(byTestId('shell.palette.elsewhere.fixture.things.shop')?.textContent).toContain(
      'Switches project',
    );
    const groups = [...document.querySelectorAll('[data-testid="shell.palette.list"] [role="group"]')].map(
      (g) => g.getAttribute('aria-label'),
    );
    expect(groups[0]).toBe('Go to');
  });

  it('switches the window’s Project first when a thing belongs to another', async () => {
    calls.length = 0;
    app = await mountTestApp({ scenario: 'projects', features: [{ feature: searchFixture, applet: null }] });
    await open(app, 'orders-shop');
    (await waitFor('shell.palette.elsewhere.fixture.things.shop')).click();
    await until(() => calls.length === 2);
    expect(calls).toEqual([`switch:${SHOP}`, 'open:shop']);
    expect(app.shell.palette.value).toBe(false);
  });

  it('lists commands only after ">"', async () => {
    app = await mountTestApp({ features: [{ feature: searchFixture, applet: null }] });
    await open(app, '> orders');
    await settle();
    expect(byTestId('shell.palette.goTo.fixture.things.loose')).toBeNull();
    expect(byTestId('shell.palette.elsewhere.fixture.things.shop')).toBeNull();
  });
});
