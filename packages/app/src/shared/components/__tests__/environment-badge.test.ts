import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { createI18n } from 'vue-i18n';

import EnvironmentBadge from '../EnvironmentBadge.vue';

// WP 3.6, A11Y-6: the environment's color as text failed contrast (staging 3.2:1, development 3.3:1 in light). The
// badge is filled with the environment's color and its text uses the paired --env-*-foreground token (03 §3).
describe('EnvironmentBadge', () => {
  it('fills with the environment color and writes in its foreground token', () => {
    const i18n = createI18n({
      legacy: false,
      locale: 'en',
      messages: { en: { shell: { environment: { staging: 'Staging' } } } },
    });
    const wrapper = mount(EnvironmentBadge, {
      props: { environment: 'staging' },
      global: { plugins: [i18n] },
    });
    const style = wrapper.get('[data-testid="shared.environmentBadge.staging"]').attributes('style') ?? '';
    expect(style).toContain('background-color: var(--env-staging)');
    expect(style).toContain('color: var(--env-staging-foreground)');
    expect(wrapper.text()).toBe('Staging');
    wrapper.unmount();
  });
});
