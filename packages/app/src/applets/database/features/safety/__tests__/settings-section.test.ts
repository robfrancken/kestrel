import { mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import type { Component } from 'vue';

import { CONNECTION_IDS, mountTestApp, settle, type TestApp } from '../../../../../shell/__tests__/harness';
import { SHELL_KEY } from '../../../../../shell/use-shell';
import feature from '../feature';
import catalog from '../locales/en.json';
import { openAccepting } from './fixtures/open';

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

  it('toggles typed confirmation for production', async () => {
    const { a, section } = await mountSection();
    const toggle = section.find('[data-testid="safety.settings.typedConfirmation"]');
    expect(toggle.attributes('aria-checked')).toBe('true');
    await toggle.trigger('click');
    await settle(20);
    expect(a.shell.settings.get('safety.typedConfirmationForProduction')).toBe(false);
  });
});
