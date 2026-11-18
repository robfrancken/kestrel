import type { ScenarioName } from '@suite/mock-core';
import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  mountTestApp,
  openMenu,
  settle,
  waitFor as waitForElement,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';
import { reasonOf } from '#app/shell/__tests__/tooltip';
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

/** The id of the account of `kind` (the review scenario signs in to github.com and, with a token, gitlab.com). */
const accountId = (kind: 'github' | 'gitlab' = 'github'): string =>
  useAccountsStore().accounts.find((a) => a.kind === kind)?.id ?? '';

describe('Settings → Accounts', () => {
  it('lists each sign-in with its host, login, kind and expiry (UI-13, board SetAccounts)', async () => {
    await openAccounts('review');
    expect(items()).toHaveLength(2);
    // The page's main action sits in its header; the list ends with where the tokens are kept.
    expect(byTestId('settings.page.actions')?.contains(byTestId('accounts.list.signIn'))).toBe(true);
    expect(byTestId('accounts.list.signIn')?.textContent?.trim()).toBe('Add an account');
    expect(byTestId('accounts.list.footnote')?.textContent).toContain('secret storage');
    expect(byTestId(`accounts.list.title.${accountId()}`)?.textContent?.trim()).toBe(
      'GitHub · @ana · Ana Lima',
    );
    const text = byTestId(`accounts.list.item.${accountId()}`)?.textContent ?? '';
    expect(text).toContain('@ana');
    expect(text).toContain('Ana Lima');
    expect(text).toContain('github.com');
    expect(text).toContain('Signed in with a code');
    expect(byTestId(`accounts.list.expiry.${accountId()}`)?.textContent).toMatch(/^Signed in until /);
    // Settings v2 (board SetAccounts): one card per sign-in, with its state as a badge.
    expect(byTestId(`accounts.list.item.${accountId()}`)?.querySelector('[data-slot="card"]')).not.toBeNull();
    expect(byTestId(`accounts.list.state.${accountId()}`)?.textContent?.trim()).toBe('Working');
    // Review Phase 3 plan §3.3.2: a pasted GitLab token's own expiry, as GitLab says it.
    expect(byTestId(`accounts.list.host.${accountId('gitlab')}`)?.textContent).toBe('gitlab.com');
    expect(byTestId(`accounts.list.expiry.${accountId('gitlab')}`)?.textContent).toMatch(
      /^The token expires on /,
    );
  });

  it('says when there is no sign-in, and opens the dialog from Add an account', async () => {
    await openAccounts('review-empty');
    expect(byTestId('accounts.list.empty')?.textContent).toContain(
      'You aren’t signed in to GitHub or GitLab.',
    );
    await click('accounts.list.signIn');
    await waitFor('accounts.signIn.dialog');
  });

  it('tests a sign-in: who GitHub says it is and the requests left', async () => {
    await openAccounts('review');
    await openMenu(`accounts.list.more.${accountId()}`, WAIT_MS);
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
    await openMenu(`accounts.list.more.${accountId()}`, WAIT_MS);
    void click(`accounts.list.signOut.${accountId()}`);
    const dialog = await waitFor('shell.dialog');
    expect(dialog.textContent).toContain('Sign out of github.com?');
    await click('shell.dialog.confirm');
    await waitFor('accounts.list.signedOut');
    expect(items()).toHaveLength(1);
    await click('accounts.list.revoke');
    expect(openExternal).toHaveBeenCalledWith('https://github.com/settings/apps/authorizations');
  });

  it('shows progress while signing out, which GitLab’s revoke can make slow', async () => {
    const opened = await openAccounts('review');
    const id = accountId();
    // Hold accounts.remove's request until the progress has been seen.
    const transport = opened.transport();
    const send = transport.send.bind(transport);
    let release: () => void = () => undefined;
    transport.send = (message) => {
      if (message.t === 'req' && message.method === 'accounts.remove') release = () => send(message);
      else send(message);
    };
    await openMenu(`accounts.list.more.${id}`, WAIT_MS);
    void click(`accounts.list.signOut.${id}`);
    await waitFor('shell.dialog');
    await click('shell.dialog.confirm');
    const busy = await waitFor(`accounts.list.signingOut.${id}`);
    expect(busy.textContent).toContain('Signing out');
    expect(byTestId(`accounts.list.more.${id}`)?.hasAttribute('disabled')).toBe(true);
    release();
    await waitFor('accounts.list.signedOut');
    expect(byTestId(`accounts.list.signingOut.${id}`)).toBeNull();
  });

  it('keeps the sign-in when the user doesn’t confirm', async () => {
    const opened = await openAccounts('review');
    const methods = watchMethods(opened);
    await openMenu(`accounts.list.more.${accountId()}`, WAIT_MS);
    void click(`accounts.list.signOut.${accountId()}`);
    await waitFor('shell.dialog');
    await click('shell.dialog.cancel');
    await settle(20);
    expect(methods).not.toContain('accounts.remove');
    expect(items()).toHaveLength(2);
  });
});

describe('the sign-in dialog', () => {
  async function openDialog(
    scenario: ScenarioName,
    args?: { host: string; kind?: string },
  ): Promise<TestApp> {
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

  // Hunt 6, design question 1.
  it('says what it is for on its first step only, not while it waits or once it is done', async () => {
    await openDialog('review-empty');
    const intro = (): string | null => byTestId('accounts.signIn.intro')?.textContent ?? null;
    expect(intro()).toContain('Sign in with a code on GitHub, or paste a personal access token.');
    await click('accounts.signIn.start');
    await waitFor('accounts.signIn.code');
    expect(intro()).toBeNull();
    await waitFor('accounts.signIn.done');
    expect(intro()).toBeNull();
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

  it('signs in with a token, listing the scopes it needs and saying in plain words when GitHub refuses it', async () => {
    await openDialog('review-empty');
    await click('accounts.signIn.token');
    const input = (await waitFor('accounts.signIn.tokenInput')) as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(byTestId('accounts.signIn.tokenScopes')?.textContent).toContain('repo scope');
    expect(byTestId('accounts.signIn.clientId')).toBeNull();
    // Hunt 6, design question 17: with nothing to send, the button is off and says why.
    expect(reasonOf('accounts.signIn.tokenSubmit')).toBe('Paste a token first.');
    await type('accounts.signIn.tokenInput', 'bad-token');
    expect(reasonOf('accounts.signIn.tokenSubmit')).toBeNull();
    await click('accounts.signIn.tokenSubmit');
    // Hunt 6, design question 18: what to do, with the code in small type, not GitHub's "Bad credentials".
    const rejected = await waitFor('accounts.signIn.tokenRejected');
    expect(rejected.textContent).toContain(
      'GitHub didn’t accept this token. Check it hasn’t expired or been revoked.',
    );
    expect(byTestId('accounts.signIn.tokenRejected.code')?.textContent).toBe('AUTH_FAILED');
    expect(rejected.textContent).not.toContain('Bad credentials');
    // A new attempt clears the last one's error at once, even one the dialog itself turns down.
    await type('accounts.signIn.tokenInput', 'not a token');
    await click('accounts.signIn.tokenSubmit');
    expect(byTestId('accounts.signIn.tokenRejected')).toBeNull();
    await type('accounts.signIn.tokenInput', 'ghp_good');
    await click('accounts.signIn.tokenSubmit');
    expect((await waitFor('accounts.signIn.done')).textContent).toContain('as @ana');
    expect(useAccountsStore().accounts.map((a) => a.auth)).toEqual(['token']);
  });

  // Review Phase 3 plan §3.3 (PR 12).
  it('signs in to gitlab.com with a code, saying the api scope is asked for, and opens GitLab', async () => {
    const opened = await openDialog('review-empty', { host: 'gitlab.com' });
    const openExternal = vi
      .spyOn(opened.shell.featureContext.platform, 'openExternal')
      .mockResolvedValue(undefined);
    expect(byTestId('accounts.signIn.dialog')?.textContent).toContain('Sign in to GitLab');
    expect(byTestId('accounts.signIn.scopeNote')?.textContent).toContain('api scope');
    await click('accounts.signIn.start');
    await waitFor('accounts.signIn.code');
    await click('accounts.signIn.open');
    expect(openExternal).toHaveBeenCalledWith('https://gitlab.com/oauth/device');
    expect(byTestId('accounts.signIn.open')?.textContent).toContain('Open GitLab');
    expect((await waitFor('accounts.signIn.done')).textContent).toContain('Signed in to gitlab.com');
    expect(useAccountsStore().accounts.map((a) => [a.kind, a.host])).toEqual([['gitlab', 'gitlab.com']]);
  });

  it('says GitLab didn’t accept a token in GitLab’s name', async () => {
    await openDialog('review-empty', { host: 'gitlab.com' });
    await click('accounts.signIn.token');
    await type('accounts.signIn.tokenInput', 'bad-gitlab');
    await click('accounts.signIn.tokenSubmit');
    expect((await waitFor('accounts.signIn.tokenRejected')).textContent).toContain(
      'GitLab didn’t accept this token. Check it hasn’t expired or been revoked.',
    );
  });

  it('refuses a host another kind of account signs in to, and a GitLab bot’s token, in plain words', async () => {
    await openDialog('review', { host: 'github.com', kind: 'gitlab' });
    await click('accounts.signIn.token');
    expect(byTestId('accounts.signIn.tokenScopes')?.textContent).toContain('api scope');
    await type('accounts.signIn.tokenInput', 'glpat-ana');
    await click('accounts.signIn.tokenSubmit');
    expect((await waitFor('accounts.signIn.refused')).textContent).toContain(
      'github.com already has a GitHub sign-in',
    );

    // Opened again, the dialog starts afresh.
    await app!.shell.commands.execute('accounts.signIn', { host: 'gitlab.acme.dev' });
    await until(() => byTestId('accounts.signIn.refused') === null);
    await click('accounts.signIn.token');
    await type('accounts.signIn.tokenInput', 'glbot-project');
    await click('accounts.signIn.tokenSubmit');
    expect((await waitFor('accounts.signIn.refused')).textContent).toContain('bot');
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
