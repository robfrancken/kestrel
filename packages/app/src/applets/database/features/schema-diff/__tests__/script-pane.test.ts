import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';

import catalog from '#app/applets/database/features/schema-diff/locales/en.json';
import ScriptPane from '../components/ScriptPane.vue';
import type { ScriptResult } from '../composables/session';

// The script pane's disabled reasons (review of #541): checked differences that need no statements say so, rather
// than asking the user to check one.

let wrapper: ReturnType<typeof mount<typeof ScriptPane>> | null = null;
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

function render(script: ScriptResult | null) {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: catalog } });
  wrapper = mount(ScriptPane, {
    props: {
      script,
      format: 'sql',
      scripting: false,
      dialect: 'sqlite',
      canOpenInQuery: true,
      targetLabel: 'shop',
    },
    global: { plugins: [i18n], stubs: { ShortcutHint: true, ScriptText: true } },
  });
  return wrapper;
}

/** The reason a button announces (CommonButton's disabledReason): the last id in its aria-describedby. */
const reason = (action: string): string | undefined => {
  const button = wrapper?.get(`[data-testid="schemaDiff.script.${action}"]`);
  if (button?.attributes('aria-disabled') !== 'true') return undefined;
  const id = button.attributes('aria-describedby')?.split(' ').at(-1);
  return wrapper
    ?.findAll('.sr-only')
    .find((el) => el.attributes('id') === id)
    ?.text();
};

describe('the script pane', () => {
  it('asks for a checked difference when there is no script', () => {
    render(null);
    for (const action of ['copy', 'save', 'openInQuery', 'apply'])
      expect(reason(action)).toBe('Check at least one difference first');
  });

  it('says the checked differences need no statements when their script is empty', () => {
    render({ text: '', statements: [], warnings: [] } as unknown as ScriptResult);
    for (const action of ['copy', 'save', 'openInQuery', 'apply'])
      expect(reason(action)).toBe('The checked differences need no statements');
    expect(wrapper?.text()).toContain('The checked differences need no statements');
  });

  it('runs nothing when Apply is off: click, Enter and Space are ignored', async () => {
    render(null);
    const apply = wrapper!.get('[data-testid="schemaDiff.script.apply"]');
    expect(apply.attributes('disabled')).toBeUndefined();
    expect(apply.attributes('aria-disabled')).toBe('true');
    await apply.trigger('click');
    await apply.trigger('keydown', { key: 'Enter' });
    await apply.trigger('keydown', { key: ' ' });
    expect(wrapper!.emitted('apply')).toBeUndefined();
    expect(reason('apply')).toBe('Check at least one difference first');
  });
});
