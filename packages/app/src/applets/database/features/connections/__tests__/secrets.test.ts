import { getActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useConnectionsUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  mountConnections,
  overrideCore,
  type,
  waitFor,
  watchRequests,
  type TestApp,
} from './helpers';

// WP 1.11 scope item 2 (secrets) and Review Focus 1: a stored secret is never shown or sent back.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const input = (id: string): HTMLInputElement => {
  const el = byTestId(id);
  if (!el) throw new Error(`No ${id}`);
  return el as HTMLInputElement;
};

async function editProdEu(): Promise<void> {
  useConnectionsUiStore().openForm({ connectionId: CONNECTION_IDS.prodEu });
  await waitFor('connections.form.body');
}

const savedDraft = (requests: { method: string; params: unknown }[]): Record<string, unknown> =>
  (requests.find((r) => r.method === 'connections.save')?.params as { draft: Record<string, unknown> }).draft;

describe('stored secrets', () => {
  it('shows a stored secret as a masked "saved" placeholder and never sends it back', async () => {
    app = await mountConnections();
    const requests = watchRequests(app);
    await editProdEu();
    const field = input('connections.form.secret.dbPassword');
    expect(field.type).toBe('password');
    expect(field.value).toBe('');
    expect(field.placeholder).toContain('Saved');
    expect(byTestId('connections.form.secret.dbPassword.saved')).not.toBeNull();
    await click('connections.form.save');
    expect(savedDraft(requests).secrets ?? {}).toEqual({});
    expect(app.mock.state.connections.get(CONNECTION_IDS.prodEu)?.storedSecrets).toEqual(['dbPassword']);
  });

  it('replaces a stored secret when the user types, and forgets the typed value after saving', async () => {
    app = await mountConnections();
    const requests = watchRequests(app);
    await editProdEu();
    await type(input('connections.form.secret.dbPassword'), 'n3w-s3cret');
    expect(JSON.stringify(getActivePinia()?.state.value)).not.toContain('n3w-s3cret');
    await click('connections.form.save');
    expect(savedDraft(requests).secrets).toEqual({ dbPassword: 'n3w-s3cret' });
    useConnectionsUiStore().openForm({ connectionId: CONNECTION_IDS.prodEu });
    await waitFor('connections.form.body');
    expect(input('connections.form.secret.dbPassword').value).toBe('');
    expect(document.body.innerHTML).not.toContain('n3w-s3cret');
  });

  it('deletes a stored secret with the clear button (sends null)', async () => {
    app = await mountConnections();
    const requests = watchRequests(app);
    await editProdEu();
    await click('connections.form.secret.dbPassword.clear');
    expect(input('connections.form.secret.dbPassword').placeholder).not.toContain('Saved');
    await click('connections.form.save');
    expect(savedDraft(requests).secrets).toEqual({ dbPassword: null });
    expect(app.mock.state.connections.get(CONNECTION_IDS.prodEu)?.storedSecrets).toEqual([]);
  });

  it('chooses "store" or "ask every time" per secret', async () => {
    app = await mountConnections();
    vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValue(true);
    await editProdEu();
    const policy = input('connections.form.secret.dbPassword.policy');
    expect(policy.value).toBe('store');
    await type(policy, 'ask');
    await click('connections.form.save');
    expect(app.mock.state.connections.get(CONNECTION_IDS.prodEu)?.secretPolicy).toEqual({
      dbPassword: 'ask',
    });
  });

  it('says at once that "ask every time" deletes the saved password, and asks before saving', async () => {
    app = await mountConnections();
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValueOnce(false);
    await editProdEu();
    expect(byTestId('connections.form.secret.dbPassword.askDeletes')).toBeNull();
    await type(input('connections.form.secret.dbPassword.policy'), 'ask');
    expect(byTestId('connections.form.secret.dbPassword.askDeletes')?.textContent).toContain(
      'removes the saved value',
    );
    await click('connections.form.save');
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ confirmLabel: 'Save and delete the saved password', destructive: true }),
    );
    // Cancel keeps the form open and the stored password.
    expect(byTestId('connections.form.body')).not.toBeNull();
    expect(app.mock.state.connections.get(CONNECTION_IDS.prodEu)?.storedSecrets).toEqual(['dbPassword']);

    confirm.mockResolvedValueOnce(true);
    await click('connections.form.save');
    expect(app.mock.state.connections.get(CONNECTION_IDS.prodEu)?.storedSecrets).toEqual([]);
  });

  it("doesn't ask when saving deletes nothing", async () => {
    app = await mountConnections();
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm');
    await editProdEu();
    await click('connections.form.save');
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe('a weak secret store', () => {
  it('shows a warning and defaults new secrets to "ask"', async () => {
    app = await mountConnections();
    overrideCore(app, {
      'app.info': () => ({
        appVersion: '0',
        contractVersion: '0',
        platform: 'linux',
        arch: 'x64',
        dataDir: '/tmp',
        secretStorage: { available: true, backend: 'basic_text', weak: true },
      }),
    });
    await click('connections.welcome.new');
    await waitFor('connections.form.body');
    expect(byTestId('connections.form.weakSecrets')).not.toBeNull();
    expect(input('connections.form.secret.dbPassword.policy').value).toBe('ask');
  });

  it('shows no warning on a strong store', async () => {
    app = await mountConnections();
    await click('connections.welcome.new');
    await waitFor('connections.form.body');
    expect(byTestId('connections.form.weakSecrets')).toBeNull();
    expect(input('connections.form.secret.dbPassword.policy').value).toBe('store');
  });
});
