import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  CONNECTION_IDS,
  compared,
  mountDiff,
  openTab,
  run,
  settle,
  waitFor,
  watchRequests,
  watchToasts,
  type TestApp,
} from './helpers';
import { inert } from '#app/shell/__tests__/tooltip';

// Apply (WP 5.12 Task 7.3): a review of exactly what runs, the gate's confirmation through the safety feature's dialog
// and one retry with its token, a compare again afterwards, and the errors an apply can meet.

vi.setConfig({ testTimeout: 60_000 });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function reviewed(connectionId: string): Promise<TestApp> {
  app = await mountDiff(connectionId);
  await openTab(app);
  await compared(app);
  (byTestId('schemaDiff.tree.selectAll') as HTMLElement).click();
  await settle(400);
  await run(app, 'schemaDiff.apply');
  await waitFor('schemaDiff.review');
  // The statements' preview loads its editor.
  await settle(300);
  return app;
}

const confirm = async () => {
  (byTestId('schemaDiff.review.confirm') as HTMLElement).click();
  await settle(300);
};

describe('the review', () => {
  it('shows the statements, the warnings and the destructive items before anything runs', async () => {
    const opened = await reviewed(CONNECTION_IDS.localSqlite);
    // The preview shows the script from its first statement (CodeMirror draws only the lines in view).
    expect(byTestId('schemaDiff.review.statements')?.textContent).toMatch(/CREATE TABLE/);
    expect(byTestId('schemaDiff.review.destructive')?.textContent).toMatch(/legacy_orders/);
    const applied = watchRequests(opened, 'diff.apply');
    (byTestId('schemaDiff.review.cancel') as HTMLElement).click();
    await settle();
    expect(applied).toEqual([]);
  });

  it('says that MySQL commits each change at once', async () => {
    await reviewed(CONNECTION_IDS.devMaria);
    expect(byTestId('schemaDiff.review.nonTransactional')).not.toBeNull();
  });
});

describe('applying', () => {
  it('asks through the confirmation dialog, retries once with its token, then compares again', async () => {
    const opened = await reviewed(CONNECTION_IDS.prodEu);
    const confirmations = vi
      .spyOn(opened.shell.featureContext.services.get('executionConfirm'), 'confirm')
      .mockResolvedValue(true);
    const applied = watchRequests(opened, 'diff.apply');
    const compares = watchRequests(opened, 'diff.compare');
    const toasts = watchToasts(opened);
    await confirm();
    expect(confirmations).toHaveBeenCalledWith(
      expect.objectContaining({ origin: 'structure', status: 'needsConfirmation' }),
    );
    expect(applied).toHaveLength(2);
    expect(applied[1]?.['confirmationToken']).toEqual(expect.any(String));
    expect(compares).toHaveLength(1);
    expect(toasts).toEqual([expect.objectContaining({ kind: 'success' })]);
  });

  it('says why the review’s buttons are disabled while the changes run, and drops it after', async () => {
    const opened = await reviewed(CONNECTION_IDS.prodEu);
    expect(byTestId('schemaDiff.review.disabledReason')).toBeNull();
    let answer: (value: boolean) => void = () => undefined;
    vi.spyOn(opened.shell.featureContext.services.get('executionConfirm'), 'confirm').mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    );
    await confirm();
    expect(byTestId('schemaDiff.review.disabledReason')?.textContent?.trim()).toBe(
      'Wait for the changes to finish running',
    );
    expect(inert('schemaDiff.review.confirm')).toBe(true);
    answer(false);
    await settle(50);
    expect(byTestId('schemaDiff.review.disabledReason')).toBeNull();
  });

  it('starts no second apply while one runs: Confirm ignores click and Enter', async () => {
    const opened = await reviewed(CONNECTION_IDS.prodEu);
    const asked = vi
      .spyOn(opened.shell.featureContext.services.get('executionConfirm'), 'confirm')
      .mockImplementation(() => new Promise<boolean>(() => undefined));
    const applied = watchRequests(opened, 'diff.apply');
    await confirm();
    expect(applied).toHaveLength(1);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(inert('schemaDiff.review.confirm')).toBe(true);
    const button = byTestId('schemaDiff.review.confirm') as HTMLElement;
    button.focus();
    expect(document.activeElement).toBe(button);
    button.click();
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle(300);
    expect(applied).toHaveLength(1);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('runs nothing when the confirmation is declined', async () => {
    const opened = await reviewed(CONNECTION_IDS.prodEu);
    vi.spyOn(opened.shell.featureContext.services.get('executionConfirm'), 'confirm').mockResolvedValue(
      false,
    );
    const applied = watchRequests(opened, 'diff.apply');
    await confirm();
    expect(applied).toHaveLength(1);
  });

  it('shows a banner with Compare again when the target changed since the compare', async () => {
    await reviewed(CONNECTION_IDS.stagingShop);
    await confirm();
    expect(byTestId('schemaDiff.banner')?.textContent).toMatch(/changed since/);
    expect(byTestId('schemaDiff.banner.compare')).not.toBeNull();
  });

  it('shows a banner when the comparison expired', async () => {
    const opened = await reviewed(CONNECTION_IDS.localSqlite);
    // The core holds a few comparisons per target: five more drop this one.
    const scope = { connectionId: CONNECTION_IDS.localSqlite, database: null, schema: null };
    const options = (opened.shell.tabs.active()?.payload as { options: never }).options;
    for (let i = 0; i < 5; i++)
      await opened.shell.featureContext.core.diff.compare({ source: scope, target: scope, options });
    await confirm();
    expect(byTestId('schemaDiff.banner')?.textContent).toMatch(/expired/);
  });
});
