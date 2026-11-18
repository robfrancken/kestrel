import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId, mountTestApp, settle, waitFor, type TestApp } from '#app/shell/__tests__/harness';
import { discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';
import catalog from '../locales/en.json';

// Settings → Sync (UI clarity audit items 25–27), on the mock's `sync` scenario: on to a folder, secrets encrypted with
// the passphrase saved here, one conflict and two holds waiting in To review.

// The section mounts every feature there is and loads lazily: slower than Vitest's 5 s default in a busy full run.
vi.setConfig({ testTimeout: 60_000 });
const WAIT_MS = 20_000;

const t = catalog.sync;

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app?.el.remove();
  app = null;
});

async function until(check: () => boolean, what: string): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < WAIT_MS && !check()) await settle(10);
  expect(check(), what).toBe(true);
}

async function openSync(): Promise<TestApp> {
  app = await mountTestApp({
    scenario: 'sync',
    features: discoverFeatures(),
    catalogs: discoverFeatureLocales(),
  });
  await app.shell.commands.execute('settings.open', { section: 'sync' });
  await waitFor('sync.section', WAIT_MS);
  await until(() => byTestId('sync.target') !== null, 'the status loads');
  return app;
}

const status = () => app!.mock.createClient().sync.status();

const click = async (id: string): Promise<void> => {
  const el = byTestId(id);
  expect(el, id).not.toBeNull();
  el!.click();
  await settle(20);
};

describe('Settings → Sync: what each control drops', () => {
  it('Turn off says it drops the items waiting for review and the passphrase, and Cancel keeps sync on', async () => {
    await openSync();
    await until(() => document.querySelectorAll('[data-testid^="sync.item."]').length > 0, 'the items load');
    expect(byTestId('sync.turnOff')?.textContent).toContain(t.turnOff.button);
    void click('sync.turnOff');
    const dialog = await waitFor('shell.dialog', WAIT_MS);
    expect(dialog.textContent).toContain('3 items waiting in To review');
    expect(dialog.textContent).toContain('passphrase');
    await click('shell.dialog.cancel');
    expect((await status()).target).not.toBeNull();

    void click('sync.turnOff');
    await waitFor('shell.dialog', WAIT_MS);
    await click('shell.dialog.confirm');
    await until(() => byTestId('sync.state')?.textContent === t.state.off, 'sync is off');
    // Settings v2 (board SetSync): the status is a card, its state a badge.
    expect(byTestId('sync.status')?.getAttribute('data-slot')).toBe('card');
    expect(byTestId('sync.state')?.getAttribute('data-slot')).toBe('badge');
  });

  it('asks before forgetting the passphrase, saying sync pauses, and Cancel keeps it', async () => {
    await openSync();
    await waitFor('sync.passphrase.forget', WAIT_MS);
    expect(byTestId('sync.passphrase.forget')?.textContent).toContain(t.passphrase.forget);
    void click('sync.passphrase.forget');
    const dialog = await waitFor('shell.dialog', WAIT_MS);
    expect(dialog.textContent).toContain('pauses');
    await click('shell.dialog.cancel');
    expect((await status()).hasPassphrase).toBe(true);

    void click('sync.passphrase.forget');
    await waitFor('shell.dialog', WAIT_MS);
    await click('shell.dialog.confirm');
    await until(() => byTestId('sync.passphrase.forget') === null, 'the passphrase is forgotten');
    expect((await status()).hasPassphrase).toBe(false);
  });

  it('names what keeping this computer’s version of a conflict does to the other one', async () => {
    await openSync();
    const keep = await waitFor('sync.item.sync-item-conflict.dismiss', WAIT_MS);
    expect(keep.textContent).toContain(t.review.dismiss);
    expect(byTestId('sync.item.sync-item-conflict.row')?.textContent).toContain(t.review.dismissHint);
  });
});
