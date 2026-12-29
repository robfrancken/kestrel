import { afterEach, describe, expect, it } from 'vitest';

import { byTestId, mountTestApp, settle, waitFor, type TestApp } from '#app/shell/__tests__/harness';
import { confirmingVariants } from '#app/shared/components/__tests__/buttons';
import feature from '../feature';
import catalog from '../locales/en.json';
import { confirmation, destructiveOnProduction, endingSession, ORIGINS, statement } from './fixtures/origins';
import { off } from '#app/shell/__tests__/tooltip';

// WP 2.6 item 1: the rich executionConfirm dialog (acceptance criteria 1, 2 and 7).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function mountSafety(): Promise<TestApp> {
  app = await mountTestApp({ features: [{ feature, applet: 'database' }], catalogs: [catalog] });
  return app;
}

const confirmService = (a: TestApp) => a.shell.services.get('executionConfirm');
const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const all = (id: string): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
];

async function type(id: string, value: string): Promise<void> {
  const input = (await waitFor(id)) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input'));
  await settle();
}

const key = (el: Element, k: string): void =>
  void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

/** Records how the promise settled without awaiting it. */
function track(promise: Promise<boolean>): { value: boolean | undefined } {
  const state: { value: boolean | undefined } = { value: undefined };
  void promise.then((v) => (state.value = v));
  return state;
}

describe('safety executionConfirm', () => {
  it('replaces the shell default: the basic dialog never shows', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(confirmation());
    await waitFor('safety.confirm.dialog');
    expect(byTestId('shell.dialog')).toBeNull();
    expect(a.shell.dialogs.queue.value).toHaveLength(0);
  });

  it('names the connection and environment in the heading, with the environment pill', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(destructiveOnProduction());
    await waitFor('safety.confirm.dialog');
    expect(text('safety.confirm.heading')).toBe('Run 3 statements on prod-eu (production)?');
    const pill = byTestId('shared.environmentBadge.production');
    expect(pill?.textContent?.trim()).toBe('Production');
    expect(pill?.getAttribute('style')).toContain('--env-production');
  });

  it('shows the pill in the request environment, and previews the statements on a surface-1 card', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(confirmation());
    await waitFor('safety.confirm.dialog');
    expect(byTestId('shared.environmentBadge.staging')?.textContent?.trim()).toBe('Staging');
    expect(byTestId('shared.environmentBadge.production')).toBeNull();
    expect(byTestId('safety.confirm.statement')?.className).toContain('bg-surface-1');
    expect(byTestId('safety.confirm.statement')?.className).toContain('border-line');
  });

  it('outlines a destructive statement in danger, not in the neutral line', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(destructiveOnProduction());
    await waitFor('safety.confirm.dialog');
    const destructive = all('safety.confirm.statement').find((el) =>
      el.querySelector('[data-testid="safety.confirm.destructive"]'),
    );
    expect(destructive?.className).toContain('border-danger');
    expect(destructive?.className).not.toContain('border-line');
  });

  it('has exactly one confirming button in the footer: default, or destructive when it is destructive', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(confirmation());
    const confirm = await waitFor('safety.confirm.confirm');
    const variants = (): string[] => confirmingVariants(byTestId('safety.confirm.dialog'));
    expect(variants()).toEqual(['default']);
    expect(confirm.getAttribute('data-variant')).toBe('default');
    confirm.click();
    await settle(30);
    void confirmService(a).confirm(destructiveOnProduction());
    await waitFor('safety.confirm.dialog');
    expect(variants()).toEqual(['destructive']);
  });

  it('moves focus back to Cancel for the next queued request', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(confirmation({ connectionName: 'first' }));
    const second = track(confirmService(a).confirm(confirmation({ connectionName: 'second' })));
    const confirm = await waitFor('safety.confirm.confirm');
    confirm.focus();
    confirm.click();
    await settle(30);
    expect(text('safety.confirm.heading')).toContain('second');
    expect(document.activeElement?.getAttribute('data-testid')).toBe('safety.confirm.cancel');
    key(document.activeElement!, 'Enter');
    await settle(10);
    expect(second.value).not.toBe(true);
  });

  it('lists each statement with highlighting, a kind chip and reasons in plain words', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(destructiveOnProduction());
    await waitFor('safety.confirm.dialog');
    const statements = all('safety.confirm.statement');
    expect(statements).toHaveLength(3);
    expect(all('safety.confirm.kind').map((el) => el.textContent?.trim())).toEqual(['READ', 'WRITE', 'DDL']);
    expect(statements[1]?.querySelector('[data-token="keyword"]')?.textContent).toBe('DELETE');
    const reasons = all('safety.confirm.reason').map((el) => el.textContent?.trim());
    expect(reasons).toContain('No WHERE clause: affects every row');
    expect(reasons).toContain('Drops the object and everything in it');
  });

  it('shows TRANSACTION, SESSION and UNKNOWN chips', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(
      confirmation({
        statements: [
          statement('BEGIN', 'transaction', [], 0),
          statement('SET search_path TO app', 'session', [], 1),
          statement('VACUUM', 'unknown', ['unknownStatement'], 2),
        ],
      }),
    );
    await waitFor('safety.confirm.dialog');
    expect(all('safety.confirm.kind').map((el) => el.textContent?.trim())).toEqual([
      'TRANSACTION',
      'SESSION',
      'UNKNOWN',
    ]);
  });

  it('draws the Production confirmation: a red shield, the badges and the typed field (UI-33, board PatDialogs)', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(destructiveOnProduction());
    await waitFor('safety.confirm.typedName');
    const dialog = byTestId('safety.confirm.dialog');
    expect(dialog?.querySelector('[data-slot="icon-tile"]')?.getAttribute('data-tone')).toBe('danger');
    expect(text('safety.confirm.count')).toBe('3 statements');
    expect(text('safety.confirm.destructiveBadge')).toBe('Destructive');
    expect(dialog?.querySelector('[data-slot="type-to-confirm"]')?.getAttribute('data-matched')).toBe(
      'false',
    );
    await type('safety.confirm.typedName', 'prod-e');
    expect(dialog?.querySelector('[data-slot="type-to-confirm-count"]')?.textContent).toBe('6/7');
  });

  it('requires the exact connection name before the confirm button enables', async () => {
    const a = await mountSafety();
    const answer = track(confirmService(a).confirm(destructiveOnProduction()));
    await waitFor('safety.confirm.typedName');
    expect(text('safety.confirm.typedExplanation')).toContain('prod-eu');
    // The element changes when its reason comes or goes (CommonButton's disabledReason), so look it up each time.
    const button = () => byTestId('safety.confirm.confirm') as HTMLButtonElement;
    expect(off('safety.confirm.confirm')).toBe(true);
    for (const near of ['prod-e', 'prod-eu ', 'PROD-EU', ' prod-eu', 'prod_eu']) {
      await type('safety.confirm.typedName', near);
      expect(off('safety.confirm.confirm')).toBe(true);
      button().click();
      button().dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await settle(10);
      expect(answer.value).toBeUndefined();
    }
    await type('safety.confirm.typedName', 'prod-eu');
    expect(off('safety.confirm.confirm')).toBe(false);
    button().click();
    await settle(10);
    expect(answer.value).toBe(true);
  });

  it('says why the confirm button is disabled until the typed name matches', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(destructiveOnProduction());
    await waitFor('safety.confirm.typedName');
    // The line above the field says what to type, so the footer says nothing more until something is typed; the
    // disabled button keeps its reason.
    expect(byTestId('safety.confirm.disabledReason')).toBeNull();
    expect(off('safety.confirm.confirm')).toBe(true);
    await type('safety.confirm.typedName', 'prod-e');
    expect(text('safety.confirm.disabledReason')).toBe("What you typed doesn't match prod-eu");
    await type('safety.confirm.typedName', 'prod-eu');
    expect(byTestId('safety.confirm.disabledReason')).toBeNull();
  });

  it('focuses Cancel by default', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(destructiveOnProduction());
    await waitFor('safety.confirm.dialog');
    await settle(20);
    expect(document.activeElement?.getAttribute('data-testid')).toBe('safety.confirm.cancel');
  });

  it('Enter does not confirm a destructive production run without the name', async () => {
    const a = await mountSafety();
    const answer = track(confirmService(a).confirm(destructiveOnProduction()));
    const input = await waitFor('safety.confirm.typedName');
    await type('safety.confirm.typedName', 'prod-e');
    key(input, 'Enter');
    await settle(10);
    expect(answer.value).toBeUndefined();
    expect(byTestId('safety.confirm.dialog')).not.toBeNull();
    key(byTestId('safety.confirm.dialog')!, 'Enter');
    await settle(10);
    expect(answer.value).toBeUndefined();

    await type('safety.confirm.typedName', 'prod-eu');
    key(input, 'Enter');
    await settle(10);
    expect(answer.value).toBe(true);
  });

  it('resolves false on Cancel and on Escape', async () => {
    const a = await mountSafety();
    const cancelled = confirmService(a).confirm(confirmation());
    (await waitFor('safety.confirm.cancel')).click();
    await expect(cancelled).resolves.toBe(false);
    await settle(10);

    const escaped = confirmService(a).confirm(confirmation());
    key(await waitFor('safety.confirm.dialog'), 'Escape');
    await expect(escaped).resolves.toBe(false);
  });

  it('resolves true on confirm when no typed name is needed', async () => {
    const a = await mountSafety();
    const confirmed = confirmService(a).confirm(confirmation());
    (await waitFor('safety.confirm.confirm')).click();
    await expect(confirmed).resolves.toBe(true);
    await settle(10);
    expect(byTestId('safety.confirm.dialog')).toBeNull();
  });

  it('shows queued requests one at a time', async () => {
    const a = await mountSafety();
    const first = track(confirmService(a).confirm(confirmation({ connectionName: 'first' })));
    const second = track(confirmService(a).confirm(confirmation({ connectionName: 'second' })));
    await waitFor('safety.confirm.dialog');
    expect(text('safety.confirm.heading')).toContain('first');
    (await waitFor('safety.confirm.confirm')).click();
    await settle(20);
    expect(first.value).toBe(true);
    expect(second.value).toBeUndefined();
    expect(text('safety.confirm.heading')).toContain('second');
  });

  const wording: Record<(typeof ORIGINS)[number], { heading: string; confirm: string }> = {
    editor: { heading: 'Run 3 statements on prod-eu (production)?', confirm: 'Run 3 statements' },
    grid: { heading: 'Save changes to prod-eu (production)?', confirm: 'Save changes' },
    structure: { heading: 'Apply structure changes to prod-eu (production)?', confirm: 'Apply changes' },
    import: { heading: 'Import data into prod-eu (production)?', confirm: 'Import' },
    sqlFile: { heading: 'Run the SQL file on prod-eu (production)?', confirm: 'Run file' },
    restore: { heading: 'Restore a backup to prod-eu (production)?', confirm: 'Restore' },
    admin: { heading: 'Run 3 administrative statements on prod-eu (production)?', confirm: 'Run' },
    ai: { heading: 'Run 3 statements written by AI on prod-eu (production)?', confirm: 'Run 3 statements' },
  };
  for (const origin of ORIGINS) {
    it(`uses ${origin} wording and the rich dialog`, async () => {
      const a = await mountSafety();
      const answer = confirmService(a).confirm(destructiveOnProduction(origin));
      await waitFor('safety.confirm.dialog');
      expect(byTestId('shell.dialog')).toBeNull();
      expect(text('safety.confirm.heading')).toBe(wording[origin].heading);
      expect(text('safety.confirm.confirm')).toBe(wording[origin].confirm);
      expect(text('safety.confirm.origin')).not.toBe('');
      await type('safety.confirm.typedName', 'prod-eu');
      (await waitFor('safety.confirm.confirm')).click();
      await expect(answer).resolves.toBe(true);
    });
  }

  it("shows the caller's note under the origin line, and nothing without one", async () => {
    const a = await mountSafety();
    const plain = confirmService(a).confirm(confirmation());
    await waitFor('safety.confirm.dialog');
    expect(byTestId('safety.confirm.note')).toBeNull();
    byTestId('safety.confirm.cancel')?.click();
    await plain;
    await settle();
    void confirmService(a).confirm(confirmation({ note: 'EXPLAIN ANALYZE runs the statement' }));
    const note = await waitFor('safety.confirm.note');
    expect(note.textContent?.trim()).toBe('EXPLAIN ANALYZE runs the statement');
    expect(note.getAttribute('role')).toBe('note');
    const origin = byTestId('safety.confirm.origin')!;
    expect(origin.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const statements = byTestId('safety.confirm.statement')!;
    expect(note.compareDocumentPosition(statements) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows a note as text, never as markup', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(confirmation({ note: '<b data-testid="injected">bold</b>' }));
    const note = await waitFor('safety.confirm.note');
    expect(note.textContent?.trim()).toBe('<b data-testid="injected">bold</b>');
    expect(byTestId('injected')).toBeNull();
  });

  it('says one statement in the singular', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(confirmation());
    await waitFor('safety.confirm.dialog');
    expect(text('safety.confirm.heading')).toBe('Run 1 statement on staging-shop (staging)?');
    expect(text('safety.confirm.confirm')).toBe('Run 1 statement');
  });
});

describe('safety executionConfirm: team floors (suite principles §4.3)', () => {
  it('shows the team line only when a team floor asked for more', async () => {
    const a = await mountSafety();
    const plain = confirmService(a).confirm(confirmation());
    await waitFor('safety.confirm.dialog');
    expect(byTestId('safety.confirm.teamFloor')).toBeNull();
    byTestId('safety.confirm.cancel')?.click();
    await plain;
    await settle();
    void confirmService(a).confirm(
      confirmation({ teamFloor: { projectName: 'shop', environmentKey: 'staging', rung: 'confirm' } }),
    );
    await waitFor('safety.confirm.teamFloor');
    expect(text('safety.confirm.teamFloor')).toBe(
      'The team’s project file for shop asks for a confirmation in staging.',
    );
  });

  it('a typed floor explains itself and demands the connection name', async () => {
    const a = await mountSafety();
    const answer = track(
      confirmService(a).confirm(
        confirmation({
          requireTypedName: true,
          teamFloor: { projectName: 'shop', environmentKey: 'staging', rung: 'typed' },
        }),
      ),
    );
    await waitFor('safety.confirm.dialog');
    expect(text('safety.confirm.teamFloor')).toBe(
      'The team’s project file for shop asks you to type the connection name in staging.',
    );
    expect(text('safety.confirm.typedExplanation')).toBe('Type staging-shop to confirm.');
    expect(off('safety.confirm.confirm')).toBe(true);
    await type('safety.confirm.typedName', 'staging-shop');
    byTestId('safety.confirm.confirm')?.click();
    await settle();
    expect(answer.value).toBe(true);
  });
});

describe('safety executionConfirm: ending or stopping a session (WP 5.10)', () => {
  it('names the session it stops: id, user, database, and its statement', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(endingSession());
    await waitFor('safety.confirm.process');
    expect(text('safety.confirm.processSession')).toBe('Session 4101 · shop_app · shop');
    expect(text('safety.confirm.processQuery')).toBe("UPDATE orders SET status = 'paid' WHERE id = 9001");
    expect(byTestId('safety.confirm.processTruncated')).toBeNull();
    const process = byTestId('safety.confirm.process')!;
    const statements = byTestId('safety.confirm.statements')!;
    expect(process.compareDocumentPosition(statements) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('leaves out what the server did not say, and says when the statement is shown in part', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(
      endingSession({
        process: { id: '17', user: null, database: null, query: 'SELECT pg_sleep(60', queryTruncated: true },
      }),
    );
    await waitFor('safety.confirm.process');
    expect(text('safety.confirm.processSession')).toBe('Session 17');
    expect(text('safety.confirm.processTruncated')).toBe('Shown in part.');
  });

  it('shows no statement for a session running nothing the account can see', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(
      endingSession({
        process: { id: '4103', user: 'reporting', database: 'shop', query: null, queryTruncated: false },
      }),
    );
    await waitFor('safety.confirm.process');
    expect(byTestId('safety.confirm.processQuery')).toBeNull();
  });

  it('has no session block for any other confirmation', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(confirmation());
    await waitFor('safety.confirm.dialog');
    expect(byTestId('safety.confirm.process')).toBeNull();
  });

  it("uses the caller's button text, and the origin's without one", async () => {
    const a = await mountSafety();
    const ending = confirmService(a).confirm(endingSession({ action: 'End session' }));
    await waitFor('safety.confirm.dialog');
    expect(text('safety.confirm.confirm')).toBe('End session');
    byTestId('safety.confirm.cancel')?.click();
    await ending;
    await settle();
    void confirmService(a).confirm(endingSession({ requireTypedName: false }));
    await waitFor('safety.confirm.dialog');
    expect(text('safety.confirm.confirm')).toBe('Run');
  });

  it('labels a statement that loses data in plain words', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(endingSession());
    await waitFor('safety.confirm.dialog');
    expect(all('safety.confirm.reason').map((el) => el.textContent?.trim())).toEqual([
      "Can lose data that can't be recovered",
    ]);
  });

  it('still asks for the typed connection name before ending a session on production', async () => {
    const a = await mountSafety();
    const answer = track(confirmService(a).confirm(endingSession({ action: 'End session' })));
    await waitFor('safety.confirm.confirm');
    expect(off('safety.confirm.confirm')).toBe(true);
    await type('safety.confirm.typedName', 'prod-eu');
    (byTestId('safety.confirm.confirm') as HTMLButtonElement).click();
    await settle();
    expect(answer.value).toBe(true);
  });

  it("shows another session's statement as inert text, its bidi controls visible", async () => {
    const a = await mountSafety();
    const query = 'SELECT 1 /* <img src=x onerror="alert(1)" data-testid="injected"> */ \u202Edrop';
    void confirmService(a).confirm(
      endingSession({
        process: { id: '4101', user: 'x\u202Ey', database: 'shop', query, queryTruncated: false },
      }),
    );
    await waitFor('safety.confirm.process');
    expect(byTestId('injected')).toBeNull();
    expect(byTestId('safety.confirm.dialog')?.querySelector('img')).toBeNull();
    expect(text('safety.confirm.processQuery')).toContain('<img src=x onerror="alert(1)"');
    expect(text('safety.confirm.processQuery')).toContain('\\u{202E}drop');
    expect(text('safety.confirm.processQuery')).not.toContain('\u202E');
    expect(text('safety.confirm.processSession')).toContain('x\\u{202E}y');
  });
});

describe('safety executionConfirm: query parameters (WP 5.13, Q6)', () => {
  it('lists the values a run sends, with secret-looking names masked', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm({
      ...confirmation(),
      params: { id: 7, note: null, password: 'hunter2', '1': { $t: 'decimal', v: '1.10' } },
    });
    await waitFor('safety.confirm.params');
    expect(all('safety.confirm.param').map((row) => row.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      '1 1.10',
      'id 7',
      'note NULL',
      'password ••••••',
    ]);
    expect(byTestId('safety.confirm.params')?.textContent).not.toContain('hunter2');
  });

  it('has no values block without params', async () => {
    const a = await mountSafety();
    void confirmService(a).confirm(confirmation());
    await waitFor('safety.confirm.dialog');
    expect(byTestId('safety.confirm.params')).toBeNull();
  });
});
