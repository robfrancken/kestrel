import { afterEach, describe, expect, it } from 'vitest';

import { byTestId, mountTestApp, settle, waitFor, type TestApp } from './harness';

// DialogHost answers the request it shows, and only that one (spec 02 §9.3).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const click = async (id: string): Promise<void> => {
  (await waitFor(id)).click();
  await settle(10);
};

describe('DialogHost', () => {
  it('resolves confirm with true on Confirm and false on Cancel', async () => {
    app = await mountTestApp();
    const confirmed = app.shell.dialogs.confirm({
      title: 'Discard?',
      message: 'Unsaved.',
      confirmLabel: 'Discard',
    });
    await click('shell.dialog.confirm');
    await expect(confirmed).resolves.toBe(true);

    const cancelled = app.shell.dialogs.confirm({
      title: 'Discard?',
      message: 'Unsaved.',
      confirmLabel: 'Discard',
    });
    await click('shell.dialog.cancel');
    await expect(cancelled).resolves.toBe(false);
  });

  it('answers only the request on screen when two are queued', async () => {
    app = await mountTestApp();
    const answers: boolean[] = [];
    void app.shell.dialogs
      .confirm({ title: 'First', message: '', confirmLabel: 'OK' })
      .then((ok) => answers.push(ok));
    void app.shell.dialogs
      .confirm({ title: 'Second', message: '', confirmLabel: 'OK' })
      .then((ok) => answers.push(ok));
    await click('shell.dialog.confirm');
    expect(answers).toEqual([true]);
    expect(app.shell.dialogs.queue.value).toHaveLength(1);
    expect(byTestId('shell.dialog')?.textContent).toContain('Second');
  });

  it('resolves confirm with false on Escape', async () => {
    app = await mountTestApp();
    const confirmed = app.shell.dialogs.confirm({
      title: 'Discard?',
      message: 'Unsaved.',
      confirmLabel: 'Discard',
    });
    (await waitFor('shell.dialog')).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await settle(10);
    await expect(confirmed).resolves.toBe(false);
    expect(app.shell.dialogs.queue.value).toHaveLength(0);
  });

  it('resolves prompt with the typed text', async () => {
    app = await mountTestApp();
    const value = app.shell.dialogs.prompt({ title: 'Name', label: 'Name', confirmLabel: 'Save' });
    const input = (await waitFor('shell.dialog.input')) as HTMLInputElement;
    input.value = 'orders';
    input.dispatchEvent(new Event('input'));
    await settle();
    await click('shell.dialog.confirm');
    await expect(value).resolves.toBe('orders');
  });

  // Hunt 5, F7: the alert dialog focused Cancel, so typing went nowhere and Enter cancelled.
  it('opens a prompt with its text field focused and its text selected', async () => {
    app = await mountTestApp();
    void app.shell.dialogs.prompt({
      title: 'Rename',
      label: 'Name',
      confirmLabel: 'Rename',
      initial: 'orders',
    });
    const input = (await waitFor('shell.dialog.input')) as HTMLInputElement;
    await settle(20);
    expect(byTestId('shell.dialog.pick')).toBeNull();
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 'orders'.length]);
  });

  // Hunt 5, design call 14: Quick connect's Browse…, a prompt's other way to its value.
  it("answers a prompt with its pick's value, and stays open when the pick finds none", async () => {
    app = await mountTestApp();
    const found: (string | null)[] = [null, '/data/shop.db'];
    const value = app.shell.dialogs.prompt({
      title: 'Quick connect',
      label: 'File',
      confirmLabel: 'Connect',
      pick: { label: 'Browse…', run: () => Promise.resolve(found.shift() ?? null) },
    });
    expect((await waitFor('shell.dialog.pick')).textContent?.trim()).toBe('Browse…');
    await click('shell.dialog.pick');
    expect(byTestId('shell.dialog')).not.toBeNull();
    await click('shell.dialog.pick');
    await expect(value).resolves.toBe('/data/shop.db');
  });

  it("names a prompt's action on its button", async () => {
    app = await mountTestApp();
    const renamed = app.shell.dialogs.prompt({ title: 'Rename', label: 'Name', confirmLabel: 'Rename' });
    expect((await waitFor('shell.dialog.confirm')).textContent?.trim()).toBe('Rename');
    await click('shell.dialog.confirm');
    await expect(renamed).resolves.toBe('');
  });

  // UI design pass v2 (board PatDialogs): a confirm names its action on the button; a destructive one has a red bin
  // tile and a red button. A plain confirm and a prompt have no tile (the icon rule: a tile only where it says
  // something).
  it('shows a confirm with its named action, and a destructive one in red with a bin', async () => {
    app = await mountTestApp();
    const saved = app.shell.dialogs.confirm({
      title: 'Save 3 changes?',
      message: 'To orders.',
      confirmLabel: 'Save',
    });
    expect((await waitFor('shell.dialog.confirm')).textContent?.trim()).toBe('Save');
    expect(byTestId('shell.dialog.tile')).toBeNull();
    await click('shell.dialog.confirm');
    await expect(saved).resolves.toBe(true);

    const removed = app.shell.dialogs.confirm({
      title: 'Delete “seed orders”?',
      message: 'Its code and runs go.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    await waitFor('shell.dialog.tile');
    expect(byTestId('shell.dialog.tile')?.querySelector('svg')?.getAttribute('class')).toContain('trash');
    const button = byTestId('shell.dialog.confirm')!;
    expect(button.querySelector('svg')?.getAttribute('class')).toContain('trash');
    expect(button.className).toContain('bg-destructive');
    await click('shell.dialog.cancel');
    await expect(removed).resolves.toBe(false);

    void app.shell.dialogs.prompt({ title: 'Rename', label: 'Name', confirmLabel: 'Rename' });
    await waitFor('shell.dialog.input');
    expect(byTestId('shell.dialog.tile')).toBeNull();
  });

  // UI design pass v2 (board PatDialogs, Production): the default execution confirm has a red shield tile on
  // production, the environment, the count and "Destructive" as badges, and the typed name; Run waits for the name.
  it('asks for the connection name on production, with its shield, badges and a Run that waits for the name', async () => {
    app = await mountTestApp();
    const asked = app.shell.dialogs.confirmExecution({
      status: 'needsConfirmation',
      token: 't',
      level: 'confirmWrites',
      environment: 'production',
      connectionName: 'prod-eu',
      statements: [
        {
          index: 0,
          sql: 'DROP TABLE legacy_sessions',
          start: 0,
          end: 26,
          classification: { kind: 'ddl', destructive: true, reasons: [], returnsRows: false },
        },
      ],
      requireTypedName: true,
      origin: 'editor',
    });
    const tile = await waitFor('shell.dialog.tile');
    expect(tile.querySelector('svg')?.getAttribute('class')).toContain('shield-alert');
    const badges = byTestId('shell.dialog.badges')?.textContent ?? '';
    for (const word of ['Production', '1 statement', 'Destructive']) expect(badges).toContain(word);
    const run = byTestId('shell.dialog.confirm')!;
    expect(run.className).toContain('bg-destructive');
    expect(run.hasAttribute('disabled')).toBe(true);

    const input = byTestId('shell.dialog.typedName') as HTMLInputElement;
    input.value = 'prod-e';
    input.dispatchEvent(new Event('input'));
    await settle(10);
    expect(run.hasAttribute('disabled')).toBe(true);
    input.value = 'prod-eu';
    input.dispatchEvent(new Event('input'));
    await settle(10);
    expect(run.hasAttribute('disabled')).toBe(false);
    await click('shell.dialog.confirm');
    await expect(asked).resolves.toBe(true);
  });
});
