import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';

import en from '../../shell/locales/en.json';
import { SHELL_KEY } from '../../shell/use-shell';
import EngineIcon from '../components/EngineIcon.vue';
import EnvironmentBadge from '../components/EnvironmentBadge.vue';
import ErrorBlock from '../components/ErrorBlock.vue';
import ErrorDialog from '../components/ErrorDialog.vue';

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

  const ERROR = { code: 'INTERNAL', message: 'database is locked', retryable: false } as const;
  const shellStub = { platform: { clipboard: { writeText: () => Promise.resolve() } } };

  // WP 3.6, CONS-16: what failed goes above the database's own words.
  it('puts an optional title above the error message', () => {
    const wrapper = mount(ErrorBlock, {
      props: { error: ERROR, title: "Couldn't load history" },
      global: { plugins: [i18n], provide: { [SHELL_KEY as symbol]: shellStub } },
    });
    expect(wrapper.get('[data-testid="shared.errorBlock"]').text()).toContain("Couldn't load history");
    expect(wrapper.get('[data-testid="shared.errorBlock.message"]').text()).toBe('database is locked');
  });

  // WP 3.6, CONS-16/17: an engine error from an action, in a dialog, with an optional way out.
  function mountErrorDialog() {
    return mount(ErrorDialog, {
      props: { failure: { title: 'Couldn’t reopen', error: ERROR }, actionLabel: 'Reconnect' },
      attachTo: document.body,
      global: { plugins: [i18n], provide: { [SHELL_KEY as symbol]: shellStub } },
    });
  }

  it('shows an error dialog with an optional action', async () => {
    const wrapper = mountErrorDialog();
    await wrapper.vm.$nextTick();
    const dialog = document.querySelector('[data-testid="shared.errorDialog"]');
    expect(dialog?.textContent).toContain('Couldn’t reopen');
    expect(dialog?.querySelector('[data-testid="shared.errorBlock"]')?.textContent).toContain(
      'database is locked',
    );
    (document.querySelector('[data-testid="shared.errorDialog.action"]') as HTMLElement).click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('action')).toHaveLength(1);
    // Taking the way out closes the dialog too.
    expect(wrapper.emitted('update:failure')?.at(-1)).toEqual([null]);
    wrapper.unmount();
  });

  it('closes the error dialog without the action', async () => {
    const wrapper = mountErrorDialog();
    await wrapper.vm.$nextTick();
    (document.querySelector('[data-testid="shared.errorDialog.close"]') as HTMLElement).click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('update:failure')?.at(-1)).toEqual([null]);
    expect(wrapper.emitted('action')).toBeUndefined();
    wrapper.unmount();
  });
});
