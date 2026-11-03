import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId, click, CONNECTION_IDS, mountStructure, settle, waitFor, type TestApp } from './helpers';

// UI clarity audit 2, item 10: Drop, Truncate and Rename from the palette, with no structure tab open, ask which
// object by name. The prompt names the action, and only an exact name goes on: a typo never targets another object.

vi.setConfig({ testTimeout: 60_000 });

let app: TestApp | null = null;
afterEach(async () => {
  app?.unmount();
  app = null;
  await settle();
});

/** Runs a command with no arguments and answers its "which object?" prompt with `name`. */
async function pick(command: string, name: string): Promise<void> {
  const running = (app as TestApp).shell.featureContext.commands.execute(command);
  const input = (await waitFor('shell.dialog.input')) as HTMLInputElement;
  expect(byTestId('shell.dialog.confirm')?.textContent?.trim()).toBe('Find object');
  input.value = name;
  input.dispatchEvent(new Event('input'));
  await settle();
  await click('shell.dialog.confirm');
  await running;
}

describe('picking an object by name', () => {
  it('names the action in the prompt', async () => {
    app = await mountStructure(CONNECTION_IDS.localSqlite);
    const running = app.shell.featureContext.commands.execute('structure.drop');
    expect((await waitFor('shell.dialog')).textContent).toContain('Drop which object?');
    await click('shell.dialog.cancel');
    await running;
  });

  it('refuses a near match, names it, and opens nothing', async () => {
    app = await mountStructure(CONNECTION_IDS.localSqlite);
    const toast = vi.spyOn(app.shell.featureContext.toasts, 'show');
    await pick('structure.drop', 'store_hour');
    await settle(50);
    expect(byTestId('structure.review')).toBeNull();
    const shown = toast.mock.calls.map(([t]) => t);
    expect(shown.map((t) => t.kind)).toEqual(['error']);
    expect(shown[0]?.title).toMatch(/^No object is named exactly store_hour\. Close matches: .*store_hours/);
  });

  it('goes on with an exact name', async () => {
    app = await mountStructure(CONNECTION_IDS.localSqlite);
    await pick('structure.drop', 'STORE_HOURS');
    expect((await waitFor('structure.review', 20_000)).textContent).toContain('store_hours');
  });
});
