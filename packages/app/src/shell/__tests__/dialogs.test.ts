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
    const value = app.shell.dialogs.prompt({ title: 'Name', label: 'Name' });
    const input = (await waitFor('shell.dialog.input')) as HTMLInputElement;
    input.value = 'orders';
    input.dispatchEvent(new Event('input'));
    await settle();
    await click('shell.dialog.confirm');
    await expect(value).resolves.toBe('orders');
  });

  it("names a prompt's action on its button, and falls back to OK", async () => {
    app = await mountTestApp();
    const renamed = app.shell.dialogs.prompt({ title: 'Rename', label: 'Name', confirmLabel: 'Rename' });
    expect((await waitFor('shell.dialog.confirm')).textContent?.trim()).toBe('Rename');
    await click('shell.dialog.confirm');
    await expect(renamed).resolves.toBe('');
    await settle(10);
    const plain = app.shell.dialogs.prompt({ title: 'Name', label: 'Name' });
    expect((await waitFor('shell.dialog.confirm')).textContent?.trim()).toBe('OK');
    await click('shell.dialog.confirm');
    await expect(plain).resolves.toBe('');
  });
});
