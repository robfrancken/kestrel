import type { SafeModeLevel } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import feature from '../feature';
import catalog from '../locales/en.json';
import { openAccepting } from './fixtures/open';
import { off } from '#app/shell/__tests__/tooltip';

// WP 2.6 items 2, 4 and 6: the safe-mode status control, the read-only state and the help popover
// (acceptance criteria 3 and 4).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function mountOn(connectionId: string): Promise<TestApp> {
  app = await mountTestApp({ features: [{ feature, applet: 'database' }], catalogs: [catalog] });
  await openAccepting(app, connectionId);
  await settle(10);
  return app;
}

const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const key = (el: Element, k: string): void =>
  void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

/** Starts the command without awaiting it: it may be waiting on a dialog. */
function changeLevel(
  a: TestApp,
  level: SafeModeLevel | 'default',
): { done: boolean; result: Promise<unknown> } {
  const state = { done: false, result: Promise.resolve() as Promise<unknown> };
  state.result = a.shell.commands.execute('safety.changeLevel', { level }).finally(() => (state.done = true));
  return state;
}

async function savedSafeMode(a: TestApp, id: string): Promise<string> {
  return (await a.shell.core.client.connections.get({ id })).safeMode;
}

async function type(id: string, value: string): Promise<void> {
  const input = (await waitFor(id)) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input'));
  await settle();
}

describe('safe-mode status item', () => {
  it('shows a lock icon and the effective level', async () => {
    await mountOn(CONNECTION_IDS.prodEu);
    await waitFor('safety.status.trigger');
    expect(byTestId('safety.status.icon')).not.toBeNull();
    expect(text('safety.status.label')).toBe('Confirm writes');
  });

  it('reads the rung in text-2 on a ghost xs trigger, and in text 500 at readOnly', async () => {
    const a = await mountOn(CONNECTION_IDS.stagingShop);
    const trigger = await waitFor('safety.status.trigger');
    expect(trigger.classList.contains('text-text-2')).toBe(true);
    expect(trigger.classList.contains('text-text')).toBe(false);
    expect(byTestId('safety.status.icon')?.getAttribute('class')).toContain('size-[13px]');
    await changeLevel(a, 'readOnly').result;
    await settle(10);
    const readOnly = await waitFor('safety.status.trigger');
    expect(readOnly.classList.contains('text-text')).toBe(true);
    expect(readOnly.classList.contains('font-medium')).toBe(true);
    expect(readOnly.classList.contains('text-text-2')).toBe(false);
  });

  it('reads "Read-only" at readOnly and updates the context key', async () => {
    const a = await mountOn(CONNECTION_IDS.stagingShop);
    await changeLevel(a, 'readOnly').result;
    await settle(10);
    expect(text('safety.status.label')).toBe('Read-only');
    expect(a.shell.context.get('safety.level')).toBe('readOnly');
    expect(await savedSafeMode(a, CONNECTION_IDS.stagingShop)).toBe('readOnly');
  });

  it('changes the level from its menu', async () => {
    const a = await mountOn(CONNECTION_IDS.stagingShop);
    key(await waitFor('safety.status.trigger'), 'Enter');
    (await waitFor('safety.status.level.confirmAll')).click();
    await settle(20);
    expect(text('safety.status.label')).toBe('Confirm every statement');
    expect(await savedSafeMode(a, CONNECTION_IDS.stagingShop)).toBe('confirmAll');
  });

  // UI clarity audit 2, item 16: the menu names the connection the level is saved with.
  it('names the connection in the menu and says the level is saved with it', async () => {
    const a = await mountOn(CONNECTION_IDS.stagingShop);
    key(await waitFor('safety.status.trigger'), 'Enter');
    await waitFor('safety.status.menu');
    const name = a.shell.connections.active?.name ?? '';
    expect(text('safety.status.menuTitle')).toBe(`Safe mode for ${name}`);
    expect(text('safety.status.menuHelp')).toBe(
      "Saved with the connection, so it applies every time it opens. Environment default follows the connection's environment, not the Project's.",
    );
  });

  it('goes back to the environment default', async () => {
    const a = await mountOn(CONNECTION_IDS.stagingShop);
    await changeLevel(a, 'readOnly').result;
    await changeLevel(a, 'default').result;
    await settle(10);
    expect(await savedSafeMode(a, CONNECTION_IDS.stagingShop)).toBe('default');
    expect(text('safety.status.label')).toBe('Confirm writes');
  });

  it('lowers the level off production without asking', async () => {
    const a = await mountOn(CONNECTION_IDS.stagingShop);
    const run = changeLevel(a, 'off');
    await run.result;
    expect(byTestId('safety.lower.dialog')).toBeNull();
    expect(await savedSafeMode(a, CONNECTION_IDS.stagingShop)).toBe('off');
  });

  it('raises the level on production without asking', async () => {
    const a = await mountOn(CONNECTION_IDS.prodEu);
    await changeLevel(a, 'readOnly').result;
    expect(await savedSafeMode(a, CONNECTION_IDS.prodEu)).toBe('readOnly');
  });

  it('asks before lowering the level on production, and Cancel keeps it', async () => {
    const a = await mountOn(CONNECTION_IDS.prodEu);
    const run = changeLevel(a, 'confirmDestructive');
    await waitFor('safety.lower.dialog');
    expect(text('safety.lower.heading')).toBe('Lower safe mode on prod-eu (production)?');
    expect(byTestId('safety.lower.typedName')).toBeNull();
    (await waitFor('safety.lower.cancel')).click();
    await run.result;
    expect(await savedSafeMode(a, CONNECTION_IDS.prodEu)).toBe('default');
    expect(text('safety.status.label')).toBe('Confirm writes');
  });

  it('lowers the level on production once confirmed', async () => {
    const a = await mountOn(CONNECTION_IDS.prodEu);
    const run = changeLevel(a, 'confirmDestructive');
    (await waitFor('safety.lower.confirm')).click();
    await run.result;
    expect(await savedSafeMode(a, CONNECTION_IDS.prodEu)).toBe('confirmDestructive');
  });

  it('needs the typed name to turn safe mode off on production', async () => {
    const a = await mountOn(CONNECTION_IDS.prodEu);
    const run = changeLevel(a, 'off');
    await waitFor('safety.lower.typedName');
    // The element changes when its reason comes or goes (CommonButton's disabledReason), so look it up each time.
    const button = () => byTestId('safety.lower.confirm') as HTMLButtonElement;
    for (const near of ['prod-eu ', 'Prod-eu', 'prod']) {
      await type('safety.lower.typedName', near);
      expect(off('safety.lower.confirm')).toBe(true);
      button().click();
      key(byTestId('safety.lower.typedName')!, 'Enter');
      await settle(10);
      expect(run.done).toBe(false);
    }
    await type('safety.lower.typedName', 'prod-eu');
    expect(off('safety.lower.confirm')).toBe(false);
    button().click();
    await run.result;
    expect(await savedSafeMode(a, CONNECTION_IDS.prodEu)).toBe('off');
  });

  it('says why the lowering confirm is disabled until the typed name matches', async () => {
    const a = await mountOn(CONNECTION_IDS.prodEu);
    changeLevel(a, 'off');
    await waitFor('safety.lower.typedName');
    // The line above the field says what to type, so the footer says nothing more until something is typed; the
    // disabled button keeps its reason.
    expect(byTestId('safety.lower.disabledReason')).toBeNull();
    expect(off('safety.lower.confirm')).toBe(true);
    await type('safety.lower.typedName', 'prod');
    expect(text('safety.lower.disabledReason')).toBe("What you typed doesn't match prod-eu");
    await type('safety.lower.typedName', 'prod-eu');
    expect(byTestId('safety.lower.disabledReason')).toBeNull();
    expect(off('safety.lower.confirm')).toBe(false);
  });

  it('focuses Cancel in the lowering dialog', async () => {
    const a = await mountOn(CONNECTION_IDS.prodEu);
    void changeLevel(a, 'confirmDestructive');
    await waitFor('safety.lower.dialog');
    await settle(20);
    expect(document.activeElement?.getAttribute('data-testid')).toBe('safety.lower.cancel');
  });

  it('explains each level in the help popover', async () => {
    await mountOn(CONNECTION_IDS.prodEu);
    (await waitFor('safety.status.help')).click();
    await waitFor('safety.help');
    const lines = [...document.querySelectorAll('[data-testid="safety.help.level"]')];
    expect(lines).toHaveLength(5);
    expect(text('safety.help')).toContain('Read-only');
  });

  it('is hidden without an active connection', async () => {
    app = await mountTestApp({ features: [{ feature, applet: 'database' }], catalogs: [catalog] });
    await settle(10);
    expect(byTestId('safety.status.trigger')).toBeNull();
  });
});
