import { CommonCard } from '@suite/ui-kit';
import { mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import type { Component } from 'vue';

import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { confirmingVariants } from '#app/shared/components/__tests__/buttons';
import { SHELL_KEY } from '#app/shell/use-shell';
import feature from '../feature';
import catalog from '../locales/en.json';
import { openAccepting } from './fixtures/open';
import { off } from '#app/shell/__tests__/tooltip';

// WP 2.6 item 5: the "Safety" settings section (acceptance criterion 5).

let app: TestApp | null = null;
let section: VueWrapper | null = null;
afterEach(() => {
  section?.unmount();
  section = null;
  app?.unmount();
  app = null;
});

async function mountSection(): Promise<{ a: TestApp; section: VueWrapper }> {
  const a = await mountTestApp({ features: [{ feature, applet: 'database' }], catalogs: [catalog] });
  app = a;
  const def = a.shell.registry.settingsSections.find((s) => s.id === 'safety');
  if (!def?.component) throw new Error('no safety settings section');
  const loaded: unknown = await def.component();
  const component = (loaded as { default: Component }).default;
  section = mount(component, {
    attachTo: document.body,
    global: { plugins: [a.shell.i18n], provide: { [SHELL_KEY as symbol]: a.shell } },
  });
  await settle();
  return { a, section };
}

const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

async function type(id: string, value: string): Promise<void> {
  const input = (await waitFor(id)) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input'));
  await settle();
}

const ENVIRONMENTS = ['local', 'development', 'testing', 'staging', 'production'] as const;

describe('Safety settings section', () => {
  it('is registered with a title', async () => {
    const a = await mountTestApp({ features: [{ feature, applet: 'database' }], catalogs: [catalog] });
    app = a;
    const def = a.shell.registry.settingsSections.find((s) => s.id === 'safety');
    expect(def && a.shell.i18n.global.t(def.title)).toBe('Safety');
  });

  it('shows a level select per environment with the current defaults', async () => {
    const { section } = await mountSection();
    for (const env of ENVIRONMENTS) {
      const select = section.find(`[data-testid="safety.settings.level.${env}"]`);
      expect(select.exists()).toBe(true);
      expect((select.element as HTMLSelectElement).value).toBe(
        env === 'staging' || env === 'production' ? 'confirmWrites' : 'confirmDestructive',
      );
    }
  });

  it('holds its rows in a card, as every other group of settings is (board SetNebula)', async () => {
    const { section } = await mountSection();
    const card = section.findComponent(CommonCard);
    expect(card.find('[data-testid="safety.settings.level.local"]').exists()).toBe(true);
    expect(card.find('[data-testid="safety.settings.typedConfirmation"]').exists()).toBe(true);
  });

  it('saves a changed default and connections on "default" pick it up', async () => {
    const { a, section } = await mountSection();
    await openAccepting(a, CONNECTION_IDS.prodEu);
    expect(a.shell.context.get('safety.level')).toBe('confirmWrites');
    await section.find('[data-testid="safety.settings.level.production"]').setValue('readOnly');
    await settle(20);
    expect(a.shell.settings.get('safety.defaultLevels').production).toBe('readOnly');
    expect((await a.shell.core.client.settings.get())['safety.defaultLevels'].production).toBe('readOnly');
    expect(a.shell.context.get('safety.level')).toBe('readOnly');
  });

  it('leaves connections with their own level alone', async () => {
    const { a, section } = await mountSection();
    await openAccepting(a, CONNECTION_IDS.prodEu);
    await a.shell.commands.execute('safety.changeLevel', { level: 'confirmAll' });
    await section.find('[data-testid="safety.settings.level.production"]').setValue('readOnly');
    await settle(20);
    expect(a.shell.context.get('safety.level')).toBe('confirmAll');
  });

  it('asks before lowering the production default, and Cancel keeps it', async () => {
    const { a, section } = await mountSection();
    const select = section.find('[data-testid="safety.settings.level.production"]');
    await select.setValue('confirmDestructive');
    await waitFor('safety.lower.dialog');
    expect(text('safety.lower.heading')).toBe('Lower the default safe mode for production connections?');
    expect(byTestId('safety.lower.typedName')).toBeNull();
    expect(confirmingVariants(byTestId('safety.lower.dialog'))).toEqual(['destructive']);
    (await waitFor('safety.lower.cancel')).click();
    await settle(20);
    expect(a.shell.settings.get('safety.defaultLevels').production).toBe('confirmWrites');
    expect((select.element as HTMLSelectElement).value).toBe('confirmWrites');
  });

  it('needs "production" typed to turn the production default off', async () => {
    const { a, section } = await mountSection();
    await section.find('[data-testid="safety.settings.level.production"]').setValue('off');
    await waitFor('safety.lower.typedName');
    // The element changes when its reason comes or goes (CommonButton's disabledReason), so look it up each time.
    const button = () => byTestId('safety.lower.confirm') as HTMLButtonElement;
    await type('safety.lower.typedName', 'Production');
    expect(off('safety.lower.confirm')).toBe(true);
    await type('safety.lower.typedName', 'production');
    button().click();
    await settle(20);
    expect(a.shell.settings.get('safety.defaultLevels').production).toBe('off');
  });

  it('lowers other environments without asking', async () => {
    const { a, section } = await mountSection();
    await section.find('[data-testid="safety.settings.level.staging"]').setValue('off');
    await settle(20);
    expect(byTestId('safety.lower.dialog')).toBeNull();
    expect(a.shell.settings.get('safety.defaultLevels').staging).toBe('off');
  });

  it('toggles typed confirmation for production', async () => {
    const { a, section } = await mountSection();
    const toggle = section.find('[data-testid="safety.settings.typedConfirmation"]');
    expect(toggle.attributes('aria-checked')).toBe('true');
    await toggle.trigger('click');
    await settle(20);
    expect(a.shell.settings.get('safety.typedConfirmationForProduction')).toBe(false);
  });
});
