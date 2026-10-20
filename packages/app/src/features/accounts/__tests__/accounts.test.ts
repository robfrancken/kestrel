import type { ScenarioName } from '@suite/mock-core';
import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  mountTestApp,
  settle,
  waitFor as waitForElement,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';
import { useAccountsStore } from '../stores/accounts';

// Review design §4.1 on the mock core: Settings → Accounts (list, Test, Sign out and the link to revoke on GitHub), the
// sign-in dialog through the mock's device flow and token path, and the commands that open them.
// The mock approves a device flow 2 s after it starts, denies client ID Iv1.denied, and refuses a token starting `bad`.

// Every feature mounts and the dialog loads lazily, and a device flow takes the mock's 2 s: allow more than the
// harness's defaults.
vi.setConfig({ testTimeout: 30_000 });
const WAIT_MS = 10_000;
const waitFor = (id: string): Promise<HTMLElement> => waitForElement(id, WAIT_MS);

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app?.el.remove();
  app = null;
});

async function mount(scenario: ScenarioName): Promise<TestApp> {
  app = await mountTestApp({
    features: discoverFeatures(),
    catalogs: discoverFeatureLocales(),
    scenario,
  });
  app.shell.workspace.home = false;
  await settle();
  return app;
}

async function until(check: () => boolean): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > WAIT_MS) throw new Error('timed out');
    await settle(10);
  }
}

async function click(testId: string): Promise<void> {
  (await waitFor(testId)).click();
  await flushPromises();
}

async function type(testId: string, value: string): Promise<void> {
  const input = (await waitFor(testId)) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}

/** Records the core methods the app calls (the typed client is a proxy, so calls are observed on the transport). */
function watchMethods(opened: TestApp): string[] {
  const methods: string[] = [];
  const transport = opened.transport();
  const send = transport.send.bind(transport);
  transport.send = (message) => {
    if (message.t === 'req') methods.push(message.method);
    send(message);
  };
  return methods;
}

const items = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[data-testid^="accounts.list.item."]'),
];

async function openAccounts(scenario: ScenarioName): Promise<TestApp> {
  const opened = await mount(scenario);
  await opened.shell.commands.execute('accounts.manage');
  await waitFor('accounts.section');
  await until(() => useAccountsStore().loaded);
  await settle(20);
  return opened;
}

const accountId = (): string => useAccountsStore().accounts[0]?.id ?? '';

describe('Settings → Accounts', () => {
  it('lists each sign-in with its host, login, kind and expiry', async () => {
    await openAccounts('review');
    expect(items()).toHaveLength(1);
    const text = items()[0]?.textContent ?? '';
    expect(text).toContain('@ana');
    expect(text).toContain('Ana Lima');
    expect(text).toContain('github.com');
    expect(text).toContain('Signed in with a code');
    expect(byTestId(`accounts.list.expiry.${accountId()}`)?.textContent).toMatch(/^Signed in until /);
  });

  it('says when there is no sign-in, and opens the dialog from Sign in to GitHub', async () => {
    await openAccounts('review-empty');
    expect(byTestId('accounts.list.empty')?.textContent).toContain('You aren’t signed in to GitHub.');
    await click('accounts.list.signIn');
    await waitFor('accounts.signIn.dialog');
  });

  it('tests a sign-in: who GitHub says it is and the requests left', async () => {
    await openAccounts('review');
    await click(`accounts.list.test.${accountId()}`);
    const ok = await waitFor(`accounts.list.testOk.${accountId()}`);
    expect(ok.textContent).toContain('Signed in as @ana.');
    expect(ok.textContent).toMatch(/4.998 requests left until/);
  });

  it('signs out after asking, then links to GitHub’s settings to revoke the authorization', async () => {
    const opened = await openAccounts('review');
    const openExternal = vi
      .spyOn(opened.shell.featureContext.platform, 'openExternal')
      .mockResolvedValue(undefined);
    void click(`accounts.list.signOut.${accountId()}`);
    const dialog = await waitFor('shell.dialog');
    expect(dialog.textContent).toContain('Sign out of github.com?');
    await click('shell.dialog.confirm');
    await waitFor('accounts.list.signedOut');
    expect(items()).toHaveLength(0);
    await click('accounts.list.revoke');
    expect(openExternal).toHaveBeenCalledWith('https://github.com/settings/apps/authorizations');
  });

  it('keeps the sign-in when the user doesn’t confirm', async () => {
    const opened = await openAccounts('review');
    const methods = watchMethods(opened);
    void click(`accounts.list.signOut.${accountId()}`);
    await waitFor('shell.dialog');
    await click('shell.dialog.cancel');
    await settle(20);
    expect(methods).not.toContain('accounts.remove');
    expect(items()).toHaveLength(1);
  });
});

describe('the sign-in dialog', () => {
  async function openDialog(scenario: ScenarioName, args?: { host: string }): Promise<TestApp> {
    const opened = await mount(scenario);
    await opened.shell.commands.execute('accounts.signIn', args);
    await waitFor('accounts.signIn.form');
    await settle(20);
    return opened;
  }

  it('signs in to github.com with a code: Copy, Open GitHub, waiting, then done', async () => {
    const opened = await openDialog('review-empty');
    const { platform } = opened.shell.featureContext;
    const writeText = vi.spyOn(platform.clipboard, 'writeText').mockResolvedValue(undefined);
    const openExternal = vi.spyOn(platform, 'openExternal').mockResolvedValue(undefined);
    expect(byTestId('accounts.signIn.clientId')).toBeNull();
    expect(byTestId('accounts.signIn.memoryOnly')?.getAttribute('aria-checked')).toBe('false');
    await click('accounts.signIn.start');
    const code = await waitFor('accounts.signIn.code');
    expect(code.textContent).toBe('WDJB-MJHT');
    expect(byTestId('accounts.signIn.waiting')?.textContent).toContain('Waiting for you to approve');
    await click('accounts.signIn.copy');
    expect(writeText).toHaveBeenCalledWith('WDJB-MJHT');
    await click('accounts.signIn.open');
    expect(openExternal).toHaveBeenCalledWith('https://github.com/login/device');
    const done = await waitFor('accounts.signIn.done');
    expect(done.textContent).toContain('Signed in to github.com as @ana.');
    expect(useAccountsStore().accounts.map((a) => a.host)).toEqual(['github.com']);
    await click('accounts.signIn.close');
    await until(() => byTestId('accounts.signIn.dialog') === null);
  });

  it('cancels the flow when the dialog closes while it waits', async () => {
    const opened = await openDialog('review-empty');
    const methods = watchMethods(opened);
    await click('accounts.signIn.start');
    await waitFor('accounts.signIn.code');
    await click('accounts.signIn.cancel');
    await until(() => methods.includes('accounts.signIn.cancel'));
    await until(() => byTestId('accounts.signIn.dialog') === null);
    await settle(2_500);
    expect(useAccountsStore().accounts).toEqual([]);
  });

  it('opens on an Enterprise host, asks for its App’s client ID, and says when GitHub declined', async () => {
    await openDialog('review-empty', { host: 'github.acme.internal' });
    expect((byTestId('accounts.signIn.host') as HTMLInputElement).value).toBe('github.acme.internal');
    await click('accounts.signIn.start');
    expect(byTestId('accounts.signIn.clientIdError')).not.toBeNull();
    expect(byTestId('accounts.signIn.code')).toBeNull();
    await type('accounts.signIn.clientId', 'Iv1.denied');
    await click('accounts.signIn.start');
    await waitFor('accounts.signIn.code');
    expect((await waitFor('accounts.signIn.denied')).textContent).toContain('declined');
    await click('accounts.signIn.retry');
    await waitFor('accounts.signIn.form');
  });

  it('refuses a host that isn’t one before asking the core', async () => {
    const opened = await openDialog('review-empty', { host: 'http://10.0.0.1' });
    const methods = watchMethods(opened);
    await type('accounts.signIn.clientId', 'Iv1.acme');
    await click('accounts.signIn.start');
    expect(byTestId('accounts.signIn.hostError')?.textContent).toContain('HTTPS only');
    expect(methods).not.toContain('accounts.signIn.start');
  });

  it('signs in with a token, listing the scopes it needs and showing GitHub’s refusal', async () => {
    await openDialog('review-empty');
    await click('accounts.signIn.token');
    const input = (await waitFor('accounts.signIn.tokenInput')) as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(byTestId('accounts.signIn.tokenScopes')?.textContent).toContain('repo scope');
    expect(byTestId('accounts.signIn.clientId')).toBeNull();
    await type('accounts.signIn.tokenInput', 'bad-token');
    await click('accounts.signIn.tokenSubmit');
    await waitFor('shared.errorBlock');
    expect(byTestId('shared.errorBlock')?.textContent).toContain('Bad credentials');
    await type('accounts.signIn.tokenInput', 'ghp_good');
    await click('accounts.signIn.tokenSubmit');
    expect((await waitFor('accounts.signIn.done')).textContent).toContain('as @ana');
    expect(useAccountsStore().accounts.map((a) => a.auth)).toEqual(['token']);
  });

  it('asks before replacing the host’s sign-in', async () => {
    const opened = await openDialog('review');
    const methods = watchMethods(opened);
    void click('accounts.signIn.start');
    const dialog = await waitFor('shell.dialog');
    expect(dialog.textContent).toContain('Replace the sign-in to github.com?');
    expect(dialog.textContent).toContain('as @ana');
    await click('shell.dialog.cancel');
    await settle(20);
    expect(methods).not.toContain('accounts.signIn.start');
    expect(byTestId('accounts.signIn.form')).not.toBeNull();
  });
});
