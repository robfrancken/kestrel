import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useConnectionDraftStore } from '../stores/draft';
import { useConnectionsUiStore } from '../stores/ui';
import { byTestId, click, mountConnections, settle, waitFor, watchRequests, type TestApp } from './helpers';

// B7 (2.72.0): database.connectionFromEnv, a hand-off from a site's page or its Project environment's. The core reads
// the site's `.env` and fills the form; the password stays in the core, and the form says "From .env" in its place.
// Nothing is saved until Save, which sends where the password is (never the password) and links the new connection
// to the site's environment. When `.env` changed since, the form can be filled again.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

/** The form loads lazily: in a busy run that takes longer than the harness's 2 s wait. */
const LOAD_MS = 10_000;

const text = (id: string): string => byTestId(id)?.textContent?.trim() ?? '';
const value = (id: string): string => (byTestId(id) as HTMLInputElement | null)?.value ?? '';

async function fill(running: TestApp, siteName: string): Promise<string> {
  const sites = await running.mock.createClient().sites.list({});
  const site = sites.find((one) => one.name === siteName)!;
  await running.shell.commands.execute('database.connectionFromEnv', {
    ...(site.projectId === null ? {} : { projectId: site.projectId }),
    ...(site.environmentKey === null ? {} : { environmentKey: site.environmentKey }),
    targetId: site.id,
    payload: {},
  });
  await settle();
  return site.id;
}

describe('database.connectionFromEnv, a hand-off', () => {
  it('fills the form from the site’s .env, saves only on Save, and links it to the site’s environment', async () => {
    app = await mountConnections({ scenario: 'sites' });
    const requests = watchRequests(app);
    const siteId = await fill(app, 'shop');
    await waitFor('connections.form.fromEnv', LOAD_MS);
    expect(text('connections.form.fromEnv')).toContain(
      "Filled from shop's .env. Nothing is saved until you press Save.",
    );
    expect(value('connections.form.field.host')).toBe('127.0.0.1');
    expect(value('connections.form.field.database')).toBe('shop');
    const password = byTestId('connections.form.secret.dbPassword') as HTMLInputElement;
    expect(password.placeholder).toBe('From .env');
    expect(password.disabled).toBe(true);
    expect(requests.map((r) => r.method)).not.toContain('connections.save');

    await click('connections.form.save');
    await settle();
    const save = requests.find((r) => r.method === 'connections.save')!.params as {
      draft: { secrets?: unknown; environment: string };
      passwordFrom: unknown;
    };
    expect(save.passwordFrom).toMatchObject({ kind: 'env', siteId });
    expect(save.draft.secrets).toBeUndefined();
    expect(save.draft.environment).toBe('local');
    expect(requests.find((r) => r.method === 'projects.link')?.params).toMatchObject({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
    });
    const saved = (await app.mock.createClient().connections.list()).connections.find(
      (c) => c.name === 'shop',
    );
    expect(saved?.storedSecrets).toEqual(['dbPassword']);
    expect(useConnectionsUiStore().form).toBeNull();
  });

  it('notes a field left blank, and takes a typed password instead of .env’s', async () => {
    app = await mountConnections({ scenario: 'sites' });
    await fill(app, 'feature-x');
    await waitFor('connections.form.fromEnv', LOAD_MS);
    expect(text('connections.form.fromEnv.note.password')).toBe(
      'Password was left blank: .env sets it from another variable.',
    );
    expect(byTestId('connections.form.secret.dbPassword.typeInstead')).toBeNull();

    await fill(app, 'shop');
    await waitFor('connections.form.secret.dbPassword.typeInstead', LOAD_MS);
    await click('connections.form.secret.dbPassword.typeInstead');
    expect(useConnectionDraftStore().passwordFromEnv).toBeNull();
    expect((byTestId('connections.form.secret.dbPassword') as HTMLInputElement).disabled).toBe(false);
  });

  it('offers to fill the form again once the core says .env changed since', async () => {
    app = await mountConnections({ scenario: 'sites' });
    await fill(app, 'shop');
    await waitFor('connections.form.fromEnv', LOAD_MS);
    const filled = useConnectionDraftStore().passwordFromEnv!;
    if (filled.kind === 'proposal') throw new Error('Expected a password from .env');
    // As if `.env` changed after the form was filled: the core no longer matches its check.
    useConnectionDraftStore().passwordFromEnv = { ...filled, check: 'x'.repeat(43) };
    await click('connections.form.save');
    await waitFor('connections.form.fromEnv.changed');
    expect(text('connections.form.fromEnv.changed')).toBe('The .env file changed since the form was filled.');
    await click('connections.form.fromEnv.refill');
    await settle();
    expect(useConnectionDraftStore().passwordFromEnv).toEqual(filled);
  });

  it('says why in a toast when the form can’t be filled, and opens nothing', async () => {
    app = await mountConnections({ scenario: 'sites' });
    const toast = vi.spyOn(app.shell.toasts, 'show');
    await fill(app, 'api');
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'error', title: "Couldn't fill the form from .env" }),
    );
    expect(useConnectionsUiStore().form).toBeNull();
  });
});

// 2.84.0 (workflow 5): database.createConnectionFromEnv, a hand-off from the Project page's `.env` notice. The core reads
// the Project root's `.env`; the form is named after the Project and, once saved, linked to its Local environment.
describe('database.createConnectionFromEnv, a hand-off', () => {
  const fillFromProject = async (running: TestApp, projectId?: string): Promise<void> => {
    await running.shell.commands.execute('database.createConnectionFromEnv', {
      ...(projectId === undefined ? {} : { projectId }),
      payload: {},
    });
    await settle();
  };

  it('fills the form from the Project’s .env, saves only on Save, and links it to the Project’s Local environment', async () => {
    app = await mountConnections({ scenario: 'projects' });
    const requests = watchRequests(app);
    await fillFromProject(app, PROJECT_IDS.shop);
    await waitFor('connections.form.fromEnv', LOAD_MS);
    expect(text('connections.form.fromEnv')).toContain("Filled from shop's .env.");
    expect(value('connections.form.name')).toBe('shop');
    expect(value('connections.form.field.host')).toBe('127.0.0.1');
    expect((byTestId('connections.form.secret.dbPassword') as HTMLInputElement).placeholder).toBe(
      'From .env',
    );
    expect(requests.find((r) => r.method === 'connections.fromEnv')?.params).toEqual({
      projectId: PROJECT_IDS.shop,
    });
    expect(requests.map((r) => r.method)).not.toContain('connections.save');

    await click('connections.form.save');
    await settle();
    const save = requests.find((r) => r.method === 'connections.save')!.params as {
      draft: { secrets?: unknown };
      passwordFrom: unknown;
    };
    expect(save.passwordFrom).toMatchObject({ kind: 'projectEnv', projectId: PROJECT_IDS.shop });
    expect(save.draft.secrets).toBeUndefined();
    expect(requests.find((r) => r.method === 'projects.link')?.params).toMatchObject({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
    });
  });

  it('does nothing without a Project', async () => {
    app = await mountConnections({ scenario: 'projects' });
    const requests = watchRequests(app);
    await fillFromProject(app);
    expect(requests.map((r) => r.method)).not.toContain('connections.fromEnv');
    expect(useConnectionsUiStore().form).toBeNull();
  });
});
