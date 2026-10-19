import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';

import en from '#app/shell/locales/en.json';
import EnvironmentBadge from '../EnvironmentBadge.vue';

// The signature environment pill (design-language design §3 item 5, amended 2026-10-19): always text, never colour
// alone (spec 03 §9). Production and staging are filled with their tag's colour, the text and the dot in its
// -foreground: white or near-black, whichever stands out more, which the built-in themes' tests and the theme
// validator check (WP 3.6, A11Y-6). The others are neutral with a plain dot.

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } });
const TAGS = ['local', 'development', 'testing', 'staging', 'production'] as const;
const NAMES = {
  local: 'Local',
  development: 'Development',
  testing: 'Testing',
  staging: 'Staging',
  production: 'Production',
};

function pill(props: InstanceType<typeof EnvironmentBadge>['$props']) {
  const wrapper = mount(EnvironmentBadge, { props, global: { plugins: [i18n] } });
  const root = wrapper.get(`[data-testid="shared.environmentBadge.${props.environment}"]`);
  const dot = root.get('[data-testid="shared.environmentBadge.dot"]');
  return { wrapper, root, style: root.attributes('style') ?? '', dot: dot.attributes('style') ?? '' };
}

describe('EnvironmentBadge', () => {
  it.each(TAGS)('names %s in text', (tag) => {
    const { wrapper } = pill({ environment: tag });
    expect(wrapper.text()).toBe(NAMES[tag]);
    wrapper.unmount();
  });

  it.each(['production', 'staging'] as const)(
    'fills %s with its colour, the text and the dot in its foreground',
    (tag) => {
      const { wrapper, style, dot } = pill({ environment: tag });
      expect(style).toContain(`background-color: var(--env-${tag});`);
      expect(style).toContain(`border-color: var(--env-${tag});`);
      expect(style).toContain(`color: var(--env-${tag}-foreground)`);
      expect(dot).toBe(`background: var(--env-${tag}-foreground);`);
      wrapper.unmount();
    },
  );

  it.each(['local', 'development', 'testing'] as const)('keeps %s neutral with a plain dot', (tag) => {
    const { wrapper, root, style, dot } = pill({ environment: tag });
    expect(style).toBe('');
    expect(root.classes()).toEqual(expect.arrayContaining(['border-line-strong', 'text-text-2']));
    expect(dot).toBe(`background: var(--env-${tag});`);
    wrapper.unmount();
  });

  it('shows a label in place of the tag name', () => {
    const { wrapper } = pill({ environment: 'production', label: 'shop · Production' });
    expect(wrapper.text()).toBe('shop · Production');
    wrapper.unmount();
  });

  it("dots a quiet tag in the connection's colour, never production or staging", () => {
    const quiet = pill({ environment: 'development', color: '#7c3aed' });
    expect(quiet.dot).toBe('background: #7c3aed;');
    quiet.wrapper.unmount();
    const loud = pill({ environment: 'production', color: '#16a34a' });
    expect(loud.style).toContain('background-color: var(--env-production);');
    expect(loud.dot).toBe('background: var(--env-production-foreground);');
    loud.wrapper.unmount();
  });
});
