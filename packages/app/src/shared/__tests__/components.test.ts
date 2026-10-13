import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';

import en from '../../shell/locales/en.json';
import { SHELL_KEY } from '../../shell/use-shell';
import EngineIcon from '../components/EngineIcon.vue';
import EnvironmentBadge from '../components/EnvironmentBadge.vue';
import ErrorBlock from '../components/ErrorBlock.vue';

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } });

describe('shared components', () => {
  it('names the environment in text, not only color', () => {
    const wrapper = mount(EnvironmentBadge, {
      props: { environment: 'production' },
      global: { plugins: [i18n] },
    });
    expect(wrapper.text()).toBe('Production');
  });

  it('draws a mark for known engines and a generic icon otherwise', () => {
    expect(
      mount(EngineIcon, { props: { engine: 'postgres' } })
        .find('[data-testid="shared.engineIcon.postgres"]')
        .exists(),
    ).toBe(true);
    expect(
      mount(EngineIcon, { props: { engine: 'duckdb' } })
        .find('[data-testid="shared.engineIcon.generic"]')
        .exists(),
    ).toBe(true);
  });

  it('shows a SuiteError’s parts and copies them', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    const wrapper = mount(ErrorBlock, {
      props: {
        error: {
          code: 'QUERY_ERROR',
          message: 'relation "x" does not exist',
          detail: 'LINE 1: select * from x',
          hint: 'Check the name.',
          engineCode: '42P01',
          retryable: false,
        },
      },
      global: {
        plugins: [i18n],
        provide: { [SHELL_KEY as symbol]: { platform: { clipboard: { writeText } } } },
      },
    });
    expect(wrapper.get('[data-testid="shared.errorBlock.detail"]').text()).toBe('LINE 1: select * from x');
    expect(wrapper.get('[data-testid="shared.errorBlock.code"]').text()).toBe('QUERY_ERROR · 42P01');
    await wrapper.get('[data-testid="shared.errorBlock.copy"]').trigger('click');
    expect(writeText).toHaveBeenCalledWith(
      'relation "x" does not exist\nLINE 1: select * from x\nCheck the name.\n(QUERY_ERROR, 42P01)',
    );
  });
});
