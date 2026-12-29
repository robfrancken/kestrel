import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';

import en from '#app/shell/locales/en.json';
import EnvironmentBadge from '../EnvironmentBadge.vue';

// The environment badge (UI design pass §1b, the v2 status badge): always text, never colour alone (spec 03 §9). A 6px
// dot in its tag's colour: Local grey, Staging amber, Production red. The text uses the tag's -text token, which the
// theme validator checks for contrast (WP 3.6, A11Y-6). Staging and production sit in a soft pill in their tint; the
// quiet tags are the dot and the name alone (calm-UI pass).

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

  it.each(['staging', 'production'] as const)(
    'draws %s as a soft pill in its tokens, with a dot in its colour',
    (tag) => {
      const { wrapper, root, style, dot } = pill({ environment: tag });
      expect(style).toContain(`background-color: var(--env-${tag}-soft)`);
      expect(style).toContain(`color: var(--env-${tag}-text)`);
      expect(style).not.toContain('border-color');
      expect(root.classes()).toEqual(
        expect.arrayContaining(['rounded-full', 'border-transparent', 'h-[22px]', 'px-2']),
      );
      expect(dot).toBe(`background: var(--env-${tag});`);
      wrapper.unmount();
    },
  );

  it.each(['local', 'development', 'testing'] as const)(
    'draws %s as its dot and name, with no pill',
    (tag) => {
      const { wrapper, root, style, dot } = pill({ environment: tag });
      expect(style).not.toContain('background-color');
      expect(style).toContain(`color: var(--env-${tag}-text)`);
      expect(root.classes()).toEqual(expect.arrayContaining(['h-[22px]', 'px-0']));
      expect(dot).toBe(`background: var(--env-${tag});`);
      wrapper.unmount();
    },
  );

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
    expect(loud.dot).toContain('background: var(--env-production)');
    loud.wrapper.unmount();
  });
});
