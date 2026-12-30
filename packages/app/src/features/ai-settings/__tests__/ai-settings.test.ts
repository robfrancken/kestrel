import type { AiAccess, AiProvider } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';
import { blockersOf, PRESETS, suggestedModel, whereSent } from '../composables/providers';
import catalog from '../locales/en.json';

// Settings → AI (WP 5.16 plan §3.8, PR 5; AI-1, AI-3, AI-4): the switch behind the data policy, the providers with
// where each sends and whether it has a key (never the key), each connection's opt-in (typed for a protected one,
// again once one becomes protected), the limits and the policy, on the mock core.

// The section tests mount every feature there is and load the section lazily: in a busy full run that takes longer
// than Vitest's 5 s default and the harness's 2 s wait (as the Agents tests do).
vi.setConfig({ testTimeout: 60_000 });
const WAIT_MS = 20_000;

const t = catalog['ai-settings'];

const provider = (extra: Partial<AiProvider>): AiProvider => ({
  id: 'p1',
  kind: 'openaiCompatible',
  name: 'Provider',
  baseUrl: 'https://api.example.com/v1',
  model: 'model-1',
  hasKey: false,
  local: false,
  ...extra,
});

describe('providers', () => {
  it('offers the five presets with their kinds and base URLs', () => {
    expect(PRESETS.map((p) => [p.id, p.kind, p.baseUrl])).toEqual([
      ['anthropic', 'anthropic', 'https://api.anthropic.com'],
      ['openai', 'openaiCompatible', 'https://api.openai.com/v1'],
      ['ollama', 'openaiCompatible', 'http://localhost:11434/v1'],
      ['lmStudio', 'openaiCompatible', 'http://localhost:1234/v1'],
      ['other', 'openaiCompatible', ''],
    ]);
  });

  it('names the host, and the port where there is one, a provider sends to', () => {
    expect(whereSent(provider({ baseUrl: 'http://localhost:11434/v1', local: true }))).toBe(
      'localhost:11434',
    );
    expect(whereSent(provider({ baseUrl: 'https://api.anthropic.com' }))).toBe('api.anthropic.com');
  });

  it('blocks a provider without a model, and an Anthropic one without a key', () => {
    expect(blockersOf(provider({}))).toEqual([]);
    expect(blockersOf(provider({ model: '' }))).toEqual(['noModel']);
    expect(blockersOf(provider({ kind: 'anthropic' }))).toEqual(['noKey']);
    expect(blockersOf(provider({ kind: 'anthropic', model: '' }))).toEqual(['noKey', 'noModel']);
    expect(blockersOf(provider({ kind: 'anthropic', hasKey: true }))).toEqual([]);
  });

  it('suggests the newest listed sonnet, else the first listed model, else none', () => {
    expect(suggestedModel(['claude-haiku-9', 'claude-sonnet-9', 'claude-sonnet-8'])).toBe('claude-sonnet-9');
    expect(suggestedModel(['gpt-x', 'gpt-y'])).toBe('gpt-x');
    expect(suggestedModel([])).toBe('');
  });
});

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app?.el.remove();
  app = null;
});

const { prodEu: PROD, stagingShop: STAGING, devMaria: DEV, localSqlite: LOCAL } = CONNECTION_IDS;

async function until(check: () => boolean, what: string): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < WAIT_MS && !check()) await settle(10);
  expect(check(), what).toBe(true);
}

/** Settings → AI: the `ai` scenario has AI on, Anthropic (with a key, the default) and a local Ollama. */
async function openAi(scenario: 'ai' | 'default' = 'ai'): Promise<TestApp> {
  app = await mountTestApp({ scenario, features: discoverFeatures(), catalogs: discoverFeatureLocales() });
  await app.shell.commands.execute('settings.open', { section: 'ai' });
  await waitFor('ai-settings.section', WAIT_MS);
  await until(() => byTestId(`ai-settings.connection.${DEV}`) !== null, 'the connections load');
  return app;
}

const text = (id: string): string => byTestId(id)?.textContent ?? '';
const click = async (id: string): Promise<void> => {
  const el = byTestId(id);
  expect(el, id).not.toBeNull();
  el!.click();
  await settle(20);
};
const type = async (id: string, value: string): Promise<void> => {
  const input = byTestId(id) as HTMLInputElement;
  expect(input, id).not.toBeNull();
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle(20);
};
const disabled = (id: string): boolean => byTestId(id)?.hasAttribute('disabled') === true;
const checked = (id: string): boolean => byTestId(id)?.getAttribute('data-state') === 'checked';
const providerNamed = async (name: string): Promise<AiProvider | undefined> =>
  (await app!.mock.createClient().ai.status()).providers.find((p) => p.name === name);
const accessOf = async (id: string): Promise<AiAccess | undefined> =>
  (await app!.mock.createClient().ai.access.list()).find((a) => a.connectionId === id);

describe('Settings → AI: the switch', () => {
  it('says what AI sees in a blue card, in words, the full sentence its tooltip (Settings v2, board SetAI)', async () => {
    await openAi('default');
    const intro = byTestId('ai-settings.intro');
    expect(intro?.textContent).toContain('AI sees only what you send');
    // Calm-UI pass: one quiet line of what it covers, no chips or icon tile.
    expect(byTestId('ai-settings.sees')?.children).toHaveLength(4);
    expect(intro?.querySelector('[data-slot="chip"], [data-slot="icon-tile"]')).toBeNull();
    expect(intro?.getAttribute('title')).toContain('Bring your own key');
    expect(byTestId('ai-settings.switch')?.getAttribute('data-slot')).toBe('card');
    // The polish pass (2026-12-24): no icon tile on a settings row, the master switch's included.
    expect(byTestId('ai-settings.switch')?.querySelector('[data-slot="icon-tile"]')).toBeNull();
  });

  it('shows the data policy before turning AI on, which says SQL, errors and plans can carry values', async () => {
    const opened = await openAi('default');
    expect(checked('ai-settings.enabled')).toBe(false);
    await click('ai-settings.enabled');
    await waitFor('ai-settings.policy.dialog', WAIT_MS);
    expect(text('ai-settings.policy.dialog')).toContain(t.policy.values);
    expect(text('ai-settings.policy.dialog')).toContain(t.policy.provider);
    await click('ai-settings.policy.cancel');
    await until(() => byTestId('ai-settings.policy.dialog') === null, 'the dialog closes');
    expect((await opened.mock.createClient().ai.status()).enabled).toBe(false);
    expect(checked('ai-settings.enabled')).toBe(false);

    await click('ai-settings.enabled');
    await waitFor('ai-settings.policy.dialog', WAIT_MS);
    await click('ai-settings.policy.confirm');
    await until(() => checked('ai-settings.enabled'), 'AI is on');
    expect((await opened.mock.createClient().ai.status()).enabled).toBe(true);
  });

  it('turns AI off without asking', async () => {
    const opened = await openAi();
    expect(checked('ai-settings.enabled')).toBe(true);
    await click('ai-settings.enabled');
    await until(() => !checked('ai-settings.enabled'), 'AI is off');
    expect(byTestId('ai-settings.policy.dialog')).toBeNull();
    expect((await opened.mock.createClient().ai.status()).enabled).toBe(false);
  });

  it('shows the data policy in the section too', async () => {
    await openAi();
    expect(text('ai-settings.policyText')).toContain(t.policy.values);
    expect(text('ai-settings.policyText')).toContain(t.policy.neverRuns);
  });
});

describe('Settings → AI: providers', () => {
  it('says where each provider sends, naming a local one’s host and port, and whether it has a key', async () => {
    await openAi();
    const anthropic = (await providerNamed('Anthropic'))!;
    const ollama = (await providerNamed('Ollama'))!;
    await until(() => byTestId(`ai-settings.provider.${ollama.id}`) !== null, 'the providers show');
    expect(text(`ai-settings.provider.${ollama.id}.where`)).toBe('Sent to localhost:11434');
    expect(text(`ai-settings.provider.${anthropic.id}.where`)).toBe('Sent to api.anthropic.com');
    expect(document.body.textContent).not.toContain('Stays on this computer');
    expect(text(`ai-settings.provider.${anthropic.id}.key`)).toBe(t.providers.keySaved);
    expect(text(`ai-settings.provider.${ollama.id}.key`)).toBe(t.providers.noKey);
    expect(text(`ai-settings.provider.${anthropic.id}.model`)).toContain('claude-sonnet-4-5');
    expect(checked(`ai-settings.provider.${anthropic.id}.default`)).toBe(true);
    expect(checked(`ai-settings.provider.${ollama.id}.default`)).toBe(false);
  });

  it('shows a provider without a model as blocked until one is picked', async () => {
    const opened = await openAi();
    const saved = await opened.mock.createClient().ai.providers.save({
      provider: {
        kind: 'openaiCompatible',
        name: 'Bare',
        baseUrl: 'https://models.example.com/v1',
        model: '',
      },
    });
    await until(() => byTestId(`ai-settings.provider.${saved.id}`) !== null, 'the new provider shows');
    expect(text(`ai-settings.provider.${saved.id}.blocker.noModel`)).toBe(t.providers.blocker.noModel);
    const anthropic = (await providerNamed('Anthropic'))!;
    expect(byTestId(`ai-settings.provider.${anthropic.id}.blocker.noModel`)).toBeNull();
  });

  it('sets the default provider', async () => {
    const opened = await openAi();
    const ollama = (await providerNamed('Ollama'))!;
    await until(() => byTestId(`ai-settings.provider.${ollama.id}.default`) !== null, 'the providers show');
    await click(`ai-settings.provider.${ollama.id}.default`);
    await until(() => checked(`ai-settings.provider.${ollama.id}.default`), 'Ollama is the default');
    expect((await opened.mock.createClient().ai.status()).defaultProviderId).toBe(ollama.id);
  });

  // UI clarity, pass 2: Save and Test say why they're off, the first missing field first.
  it('says why Save is off, and the reason follows the fields', async () => {
    await openAi();
    await click('ai-settings.add.other');
    await waitFor('ai-settings.provider.dialog', WAIT_MS);
    await type('ai-settings.provider.name', '');
    await type('ai-settings.provider.baseUrl', '');
    expect(text('ai-settings.provider.saveBlocked').trim()).toBe(t.dialog.nameNeeded);
    expect(reasonOf('ai-settings.provider.save')).toBe(t.dialog.nameNeeded);
    await type('ai-settings.provider.name', 'LAN box');
    expect(text('ai-settings.provider.saveBlocked').trim()).toBe(t.dialog.baseUrlNeeded);
    await type('ai-settings.provider.baseUrl', 'https://models.example.com/v1');
    expect(byTestId('ai-settings.provider.saveBlocked')).toBeNull();
    expect(inert('ai-settings.provider.save')).toBe(false);
  });

  it('adds a preset with its base URL filled in, and refuses http to a remote host with the reason', async () => {
    await openAi();
    await click('ai-settings.add.ollama');
    await waitFor('ai-settings.provider.dialog', WAIT_MS);
    expect((byTestId('ai-settings.provider.baseUrl') as HTMLInputElement).value).toBe(
      'http://localhost:11434/v1',
    );
    expect((byTestId('ai-settings.provider.name') as HTMLInputElement).value).toBe(t.preset.ollama.name);
    await click('ai-settings.provider.cancel');
    await until(() => byTestId('ai-settings.provider.dialog') === null, 'the dialog closes');

    await click('ai-settings.add.other');
    await waitFor('ai-settings.provider.dialog', WAIT_MS);
    await type('ai-settings.provider.name', 'LAN box');
    await type('ai-settings.provider.baseUrl', 'http://models.example.com/v1');
    await type('ai-settings.provider.model', 'llama');
    await click('ai-settings.provider.save');
    await until(() => text('ai-settings.provider.error') !== '', 'the reason shows');
    expect(text('ai-settings.provider.error')).toContain('https');
    expect(byTestId('ai-settings.provider.dialog')).not.toBeNull();
    expect(await providerNamed('LAN box')).toBeUndefined();
  });

  it('never fills in the key field, and says Key saved once a key is saved', async () => {
    await openAi();
    await click('ai-settings.add.other');
    await waitFor('ai-settings.provider.dialog', WAIT_MS);
    await type('ai-settings.provider.name', 'OpenRouter');
    await type('ai-settings.provider.baseUrl', 'https://openrouter.ai/api/v1');
    await type('ai-settings.provider.model', 'some-model');
    const key = byTestId('ai-settings.provider.key') as HTMLInputElement;
    expect(key.type).toBe('password');
    expect(key.value).toBe('');
    await type('ai-settings.provider.key', 'sk-canary-0123456789');
    await click('ai-settings.provider.save');
    await until(() => byTestId('ai-settings.provider.dialog') === null, 'the dialog closes');
    const saved = (await providerNamed('OpenRouter'))!;
    expect(saved.hasKey).toBe(true);
    expect(text(`ai-settings.provider.${saved.id}.key`)).toBe(t.providers.keySaved);
    expect(document.body.innerHTML).not.toContain('sk-canary-0123456789');

    await click(`ai-settings.provider.${saved.id}.edit`);
    await waitFor('ai-settings.provider.dialog', WAIT_MS);
    expect(byTestId('ai-settings.provider.key')).toBeNull();
    expect(text('ai-settings.provider.key.saved')).toContain(t.dialog.keySaved);
    await click('ai-settings.provider.key.replace');
    expect((byTestId('ai-settings.provider.key') as HTMLInputElement).value).toBe('');
    await click('ai-settings.provider.cancel');
    await until(() => byTestId('ai-settings.provider.dialog') === null, 'the dialog closes');

    await click(`ai-settings.provider.${saved.id}.edit`);
    await waitFor('ai-settings.provider.dialog', WAIT_MS);
    await click('ai-settings.provider.key.remove');
    await waitFor('shell.dialog', WAIT_MS);
    await click('shell.dialog.confirm');
    await until(() => byTestId('ai-settings.provider.key') !== null, 'the key field is back');
    expect((await providerNamed('OpenRouter'))?.hasKey).toBe(false);
  });

  it('asks before deleting a saved key, saying Cancel won’t bring it back, and keeps it on Cancel', async () => {
    await openAi();
    const anthropic = (await providerNamed('Anthropic'))!;
    await until(() => byTestId(`ai-settings.provider.${anthropic.id}.edit`) !== null, 'the providers show');
    await click(`ai-settings.provider.${anthropic.id}.edit`);
    await waitFor('ai-settings.provider.dialog', WAIT_MS);
    expect(text('ai-settings.provider.key.remove')).toBe(t.dialog.removeKey);
    await click('ai-settings.provider.key.remove');
    const dialog = await waitFor('shell.dialog', WAIT_MS);
    expect(dialog.textContent).toContain('Cancel');
    await click('shell.dialog.cancel');
    expect(byTestId('ai-settings.provider.key.saved')).not.toBeNull();
    expect((await providerNamed('Anthropic'))?.hasKey).toBe(true);
  });

  it('says Save and test saves first, and asks before a changed base URL deletes the saved key', async () => {
    await openAi();
    const anthropic = (await providerNamed('Anthropic'))!;
    await until(() => byTestId(`ai-settings.provider.${anthropic.id}.edit`) !== null, 'the providers show');
    await click(`ai-settings.provider.${anthropic.id}.edit`);
    await waitFor('ai-settings.provider.dialog', WAIT_MS);
    expect(text('ai-settings.provider.test')).toBe(t.dialog.test);
    expect(text('ai-settings.provider.test.hint')).toBe(t.dialog.testHint);
    await type('ai-settings.provider.baseUrl', 'https://proxy.example.com');
    await click('ai-settings.provider.test');
    const dialog = await waitFor('shell.dialog', WAIT_MS);
    expect(dialog.textContent).toContain('key');
    await click('shell.dialog.cancel');
    expect(await providerNamed('Anthropic')).toMatchObject({
      baseUrl: 'https://api.anthropic.com',
      hasKey: true,
    });

    await click('ai-settings.provider.save');
    await waitFor('shell.dialog', WAIT_MS);
    await click('shell.dialog.confirm');
    await until(() => byTestId('ai-settings.provider.dialog') === null, 'the dialog closes');
    expect(await providerNamed('Anthropic')).toMatchObject({
      baseUrl: 'https://proxy.example.com',
      hasKey: false,
    });
  });

  it('tests a provider: lists its models and suggests one, or shows the error', async () => {
    await openAi();
    await click('ai-settings.add.anthropic');
    await waitFor('ai-settings.provider.dialog', WAIT_MS);
    expect((byTestId('ai-settings.provider.model') as HTMLInputElement).value).toBe('');
    await click('ai-settings.provider.test');
    // No key: the mock refuses as Anthropic would.
    await until(() => text('ai-settings.provider.test.error') !== '', 'the error shows');
    expect(text('ai-settings.provider.test.error')).toContain('refused the key');

    await type('ai-settings.provider.key', 'sk-ant-test');
    await click('ai-settings.provider.test');
    await until(() => text('ai-settings.provider.test.models') !== '', 'the models show');
    expect(text('ai-settings.provider.test.models')).toContain('2');
    expect((byTestId('ai-settings.provider.model') as HTMLInputElement).value).toBe('claude-sonnet-4-5');
  });

  it('can’t test a provider while AI is off', async () => {
    await openAi('default');
    await click('ai-settings.add.ollama');
    await waitFor('ai-settings.provider.dialog', WAIT_MS);
    expect(inert('ai-settings.provider.test')).toBe(true);
    expect(reasonOf('ai-settings.provider.test')).toBe(t.dialog.testOff);
    expect(text('ai-settings.provider.test.off')).toBe(t.dialog.testOff);
  });

  it('removes a provider after asking', async () => {
    await openAi();
    const ollama = (await providerNamed('Ollama'))!;
    await until(() => byTestId(`ai-settings.provider.${ollama.id}.remove`) !== null, 'the providers show');
    await click(`ai-settings.provider.${ollama.id}.remove`);
    await waitFor('ai-settings.remove.dialog', WAIT_MS);
    await click('ai-settings.remove.confirm');
    await until(() => byTestId(`ai-settings.provider.${ollama.id}`) === null, 'the row goes');
    expect(await providerNamed('Ollama')).toBeUndefined();
  });
});

describe('Settings → AI: connections', () => {
  it('turns a connection that isn’t protected on and off without asking', async () => {
    await openAi();
    expect(checked(`ai-settings.connection.${LOCAL}.use`)).toBe(true);
    await click(`ai-settings.connection.${DEV}.use`);
    await until(() => checked(`ai-settings.connection.${DEV}.use`), 'dev-maria is on');
    expect(byTestId('ai-settings.access.dialog')).toBeNull();
    expect(await accessOf(DEV)).toMatchObject({ needsConfirm: false });
    await click(`ai-settings.connection.${DEV}.use`);
    await until(() => !checked(`ai-settings.connection.${DEV}.use`), 'dev-maria is off');
    expect(await accessOf(DEV)).toBeUndefined();
  });

  it('asks for a protected connection’s name, saying rows never go and values can, and refuses a wrong one', async () => {
    await openAi();
    await click(`ai-settings.connection.${STAGING}.use`);
    await waitFor('ai-settings.access.dialog', WAIT_MS);
    expect(text('ai-settings.access.rows')).toBe(t.access.rows);
    expect(text('ai-settings.access.values')).toBe(t.access.values);
    expect(disabled('ai-settings.access.confirm')).toBe(true);
    await type('ai-settings.access.typedName', 'staging-sho');
    expect(disabled('ai-settings.access.confirm')).toBe(true);
    await click('ai-settings.access.confirm');
    expect(await accessOf(STAGING)).toBeUndefined();
    await type('ai-settings.access.typedName', 'staging-shop');
    await click('ai-settings.access.confirm');
    await until(() => byTestId('ai-settings.access.dialog') === null, 'the dialog closes');
    expect(await accessOf(STAGING)).toMatchObject({ needsConfirm: false });
    expect(checked(`ai-settings.connection.${STAGING}.use`)).toBe(true);
  });

  it('cancelling the typed dialog leaves the connection off', async () => {
    await openAi();
    await click(`ai-settings.connection.${STAGING}.use`);
    await waitFor('ai-settings.access.dialog', WAIT_MS);
    await click('ai-settings.access.cancel');
    await until(() => byTestId('ai-settings.access.dialog') === null, 'the dialog closes');
    expect(await accessOf(STAGING)).toBeUndefined();
    expect(checked(`ai-settings.connection.${STAGING}.use`)).toBe(false);
  });

  it('shows Confirm again for a connection that became protected, and confirms it with the name', async () => {
    await openAi();
    expect(byTestId(`ai-settings.connection.${PROD}.use`)).toBeNull();
    await click(`ai-settings.connection.${PROD}.confirmAgain`);
    await waitFor('ai-settings.access.dialog', WAIT_MS);
    expect(text('ai-settings.access.again')).toContain('prod-eu');
    await type('ai-settings.access.typedName', 'prod-eu');
    await click('ai-settings.access.confirm');
    await until(() => byTestId(`ai-settings.connection.${PROD}.use`) !== null, 'the switch is back');
    expect(await accessOf(PROD)).toMatchObject({ needsConfirm: false });
  });
});

describe('Settings → AI: limits', () => {
  it('saves the context and output limits, with an inline error out of range', async () => {
    const opened = await openAi();
    const context = byTestId('ai-settings.limits.maxContextTokens') as HTMLInputElement;
    expect(context.closest('[data-setting-key="ai.maxContextTokens"]')).not.toBeNull();
    expect(context.value).toBe('8000');
    context.value = '12000';
    context.dispatchEvent(new Event('change', { bubbles: true }));
    await until(
      () => opened.shell.settings.settings['ai.maxContextTokens'] === 12_000,
      'the setting changes',
    );
    const output = byTestId('ai-settings.limits.maxOutputTokens') as HTMLInputElement;
    expect(output.closest('[data-setting-key="ai.maxOutputTokens"]')).not.toBeNull();
    output.value = '10';
    output.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => byTestId('ai-settings.limits.maxOutputTokens.error') !== null, 'an inline error');
    expect(opened.shell.settings.settings['ai.maxOutputTokens']).toBe(2048);
  });
});
