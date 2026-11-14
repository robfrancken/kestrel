import { getActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  click,
  mountDeploy,
  PROJECT_IDS,
  SAVED_SERVER_IDS,
  showDeploy,
  showTab,
  textOf,
  type,
  until,
  waitFor,
  watchParams,
  watchToasts,
  type TestApp,
} from './helpers';

// WP 15.15c (deploy Phase 2 plan §3.6, PR 16; DEPLOY-18, DEPLOY-19): the Environment tab against the mock's `deploy`
// scenario, where staging's .env holds APP_ENV, APP_KEY, DB_PASSWORD, MAIL_PASSWORD (empty), OLD_FLAG and MAIL_HOST.
// The .env editor is write-only: keys by name, a value typed into a password field, sent once on Save and cleared,
// never in a store, and the change named by key only. The deploy key shows its public half and fingerprint, and the
// git host's fingerprints beside a note to compare them.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const SECRET = 'n3w-S3cret value with $ and "quotes"';
const SEEDED = 'staging-db-pass';
/** Everything the app's stores hold, as text. */
const stores = (): string => JSON.stringify(getActivePinia()?.state.value ?? {});

async function environmentTab(environment = 'staging'): Promise<TestApp> {
  const mounted = await mountDeploy({ environment });
  await showDeploy(mounted, `deploy.target.${environment}`);
  await showTab('environment');
  return mounted;
}

describe('the .env keys', () => {
  it('lists each key by name and whether it is empty, never a value', async () => {
    app = await environmentTab();
    await waitFor('deploy.env.key.DB_PASSWORD');
    const names = [...document.querySelectorAll('[data-testid^="deploy.env.key."]')]
      .map((el) => el.getAttribute('data-testid'))
      .filter((id) => /^deploy\.env\.key\.[A-Z_]+$/.test(id ?? ''));
    expect(names).toEqual([
      'deploy.env.key.APP_ENV',
      'deploy.env.key.APP_KEY',
      'deploy.env.key.DB_PASSWORD',
      'deploy.env.key.MAIL_PASSWORD',
      'deploy.env.key.OLD_FLAG',
      'deploy.env.key.MAIL_HOST',
    ]);
    expect(textOf('deploy.env.key.MAIL_PASSWORD')).toContain('Empty');
    expect(textOf('deploy.env.file')).toContain('/var/www/shop-staging/shared/.env');
    expect(document.body.textContent).not.toContain(SEEDED);
    expect(stores()).not.toContain(SEEDED);
  });

  it('sends a value once from a password field, clears it, keeps it in no store, and names keys only', async () => {
    app = await environmentTab();
    await click('deploy.env.key.DB_PASSWORD.set');
    const field = (await waitFor('deploy.env.key.DB_PASSWORD.value')) as HTMLInputElement;
    expect(field.type).toBe('password');
    expect(field.autocomplete).toBe('off');
    await type('deploy.env.key.DB_PASSWORD.value', SECRET);
    await click('deploy.env.key.OLD_FLAG.remove');
    expect(textOf('deploy.env.summary')).toBe('Set DB_PASSWORD; remove OLD_FLAG');
    expect(stores()).not.toContain(SECRET);

    const sent = watchParams(app, 'deploy.env.set');
    await click('deploy.env.bar.action');
    await click('shell.dialog.confirm');
    expect(textOf('projects.confirm')).not.toContain(SECRET);
    await click('projects.confirm.run');
    await until(() => byTestId('deploy.env.key.OLD_FLAG') === null);
    expect(sent).toEqual([
      {
        projectId: PROJECT_IDS.shop,
        environmentKey: 'staging',
        changes: [
          { name: 'DB_PASSWORD', secret: SECRET },
          { name: 'OLD_FLAG', secret: null },
        ],
      },
    ]);
    expect(byTestId('deploy.env.key.DB_PASSWORD.value')).toBeNull();
    expect(byTestId('deploy.env.summary')).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
    expect(stores()).not.toContain(SECRET);
  });

  // UI design pass v2 (board OrbEnvFile): each key says Set, Empty or Will change; Undo drops every edit.
  it('says what will change, tints the row, and Undo drops the edits', async () => {
    app = await environmentTab();
    expect(textOf('deploy.env.key.DB_PASSWORD')).toContain('Set');
    await click('deploy.env.key.DB_PASSWORD.set');
    await type('deploy.env.key.DB_PASSWORD.value', SECRET);
    expect(textOf('deploy.env.key.DB_PASSWORD')).toContain('Will change');
    expect(byTestId('deploy.env.key.DB_PASSWORD')?.className).toContain('bg-warning-soft');
    await click('deploy.env.bar.undo');
    expect(byTestId('deploy.env.key.DB_PASSWORD.value')).toBeNull();
    expect(byTestId('deploy.env.summary')).toBeNull();
    expect(byTestId('deploy.env.bar')).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it('adds a key, and clears the typed value even when the core refuses it', async () => {
    app = await environmentTab();
    const toasts = watchToasts(app);
    await click('deploy.env.add');
    await type('deploy.env.new.name', 'STRIPE_KEY');
    await type('deploy.env.new.value', "it's ${HOME}");
    expect(textOf('deploy.env.summary')).toBe('Set STRIPE_KEY');
    await click('deploy.env.bar.action');
    await until(() => toasts.length > 0);
    expect(toasts[0]?.reason).toContain('read it back exactly');
    expect(toasts[0]?.reason).not.toContain('${HOME}');
    expect(((await waitFor('deploy.env.new.value')) as HTMLInputElement).value).toBe('');
    expect(stores()).not.toContain("it's");
  });

  it('names the Server Save writes to, and asks before removing keys, listing them', async () => {
    app = await environmentTab();
    await waitFor('deploy.env.key.OLD_FLAG');
    // UI design pass v2 (board OrbEnvFile): the action pill shows once something changes; its button counts the
    // changes and still names the Server.
    expect(byTestId('deploy.env.bar')).toBeNull();
    await click('deploy.env.key.OLD_FLAG.remove');
    await click('deploy.env.key.MAIL_HOST.remove');
    expect(textOf('deploy.env.bar.action')).toBe('Write 2 changes to shop-staging');

    const sent = watchParams(app, 'deploy.env.set');
    await click('deploy.env.bar.action');
    const dialog = await waitFor('shell.dialog');
    expect(dialog.textContent).toContain('OLD_FLAG, MAIL_HOST');
    expect(dialog.textContent).toContain('can’t be recovered');
    expect(textOf('shell.dialog.confirm')).toBe('Remove 2 keys and save');
    // Cancel sends nothing and keeps the keys marked.
    await click('shell.dialog.cancel');
    await until(() => byTestId('shell.dialog') === null);
    expect(sent).toEqual([]);
    expect(textOf('deploy.env.summary')).toBe('remove OLD_FLAG, MAIL_HOST');
  });

  it('saves a new value without asking when no key is removed', async () => {
    app = await environmentTab();
    const confirm = vi.spyOn(app.shell.featureContext.dialogs, 'confirm');
    await click('deploy.env.key.DB_PASSWORD.set');
    await type('deploy.env.key.DB_PASSWORD.value', SECRET);
    const sent = watchParams(app, 'deploy.env.set');
    await click('deploy.env.bar.action');
    await click('projects.confirm.run');
    await until(() => sent.length === 1 && byTestId('deploy.env.key.DB_PASSWORD.value') === null);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('refuses a key name phpdotenv can’t read before sending anything', async () => {
    app = await environmentTab();
    await click('deploy.env.add');
    await type('deploy.env.new.name', '1BAD-NAME');
    expect(textOf('deploy.env.new.error')).toContain('letters, digits and _');
    // Nothing to write yet: a bad new key isn't a change, so there is no pill.
    expect(byTestId('deploy.env.bar')).toBeNull();
  });
});

describe('the deploy key', () => {
  it('creates the key on the Server and shows only its public half and fingerprint, with Copy', async () => {
    app = await environmentTab();
    const toasts = watchToasts(app);
    await click('deploy.repoKey.create');
    await click('projects.confirm.run');
    await waitFor('deploy.repoKey.public');
    expect(textOf('deploy.repoKey.public')).toMatch(/^ssh-ed25519 \S+ /);
    expect(textOf('deploy.repoKey.fingerprint')).toMatch(/^SHA256:/);
    expect(byTestId('deploy.repoKey.create')).toBeNull();
    await click('deploy.repoKey.copy');
    await until(() => toasts.some((toast) => toast.title === 'Public key copied'));
  });

  it('shows the git host’s fingerprints beside a note to compare them, and trusts the one shown', async () => {
    app = await environmentTab();
    await waitFor('deploy.repoKey.host');
    expect(textOf('deploy.repoKey.host')).toContain('github.com');
    expect(textOf('deploy.repoKey.host')).toContain('SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU');
    expect(textOf('deploy.repoKey.compare')).toContain('Compare');
    const trusted = watchParams(app, 'deploy.repoKey.trustHost');
    await click('deploy.repoKey.trustHost');
    await click('projects.confirm.run');
    await until(() => textOf('deploy.repoKey.host').includes('Trusted'));
    expect(trusted).toEqual([
      {
        projectId: PROJECT_IDS.shop,
        environmentKey: 'staging',
        fingerprint: 'SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU',
      },
    ]);
  });
});

describe('several Servers', () => {
  it('reads and writes each Server of the environment, one at a time', async () => {
    app = await environmentTab('fleet');
    await waitFor('deploy.env.server');
    const read = watchParams(app, 'deploy.env.keys');
    const select = byTestId('deploy.env.server') as HTMLSelectElement;
    select.value = SAVED_SERVER_IDS.web2;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => read.length > 0);
    expect(read.at(-1)).toEqual({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'fleet',
      serverId: SAVED_SERVER_IDS.web2,
    });
  });
});
