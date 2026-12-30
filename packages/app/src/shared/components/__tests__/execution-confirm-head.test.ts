import type { EnvironmentTag } from '@suite/contracts';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { h } from 'vue';
import { createI18n } from 'vue-i18n';

import en from '#app/shell/locales/en.json';
import { executionDanger } from '#app/shared/execution-danger';
import ExecutionConfirmHead from '../ExecutionConfirmHead.vue';

// The head of every dialog that asks before SQL runs (UI-33, board PatDialogs: Production): one rule for how loudly it
// warns, the question, then the environment, the statement count and "Destructive" in one quiet line (no tile: calm-UI
// pass 10).

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } });
const statement = (destructive: boolean) => ({ classification: { destructive } });

describe('executionDanger', () => {
  it('is loud on production, or when a statement destroys data', () => {
    expect(executionDanger({ environment: 'production', statements: [statement(false)] })).toEqual({
      destructive: false,
      danger: true,
    });
    expect(
      executionDanger({ environment: 'staging', statements: [statement(false), statement(true)] }),
    ).toEqual({
      destructive: true,
      danger: true,
    });
    expect(executionDanger({ environment: 'local', statements: [statement(false)] })).toEqual({
      destructive: false,
      danger: false,
    });
  });
});

function head(props: { environment: EnvironmentTag; statements: readonly ReturnType<typeof statement>[] }) {
  return mount(ExecutionConfirmHead, {
    props: { testIdPrefix: 'probe', ...props },
    slots: { default: () => h('h2', { 'data-testid': 'probe.title' }, 'Run 3 statements?') },
    global: { plugins: [i18n] },
  });
}

describe('ExecutionConfirmHead', () => {
  it('draws the question, then the environment, the count and Destructive for a destructive statement on production', () => {
    const wrapper = head({
      environment: 'production',
      statements: [statement(true), statement(false), statement(false)],
    });
    expect(wrapper.find('[data-slot="icon-tile"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="probe.title"]').text()).toBe('Run 3 statements?');
    expect(
      wrapper
        .find('[data-testid="probe.environment"] [data-testid="shared.environmentBadge.production"]')
        .exists(),
    ).toBe(true);
    expect(wrapper.get('[data-testid="probe.count"]').text()).toBe('3 statements');
    expect(wrapper.get('[data-testid="probe.destructiveBadge"]').text()).toBe('Destructive');
    // The question comes first, then its facts; the count is words, not a chip.
    const order = wrapper.findAll('[data-testid^="probe."]').map((el) => el.attributes('data-testid'));
    expect(order.indexOf('probe.title')).toBeLessThan(order.indexOf('probe.badges'));
    expect(wrapper.get('[data-testid="probe.badges"]').attributes('data-slot')).toBe('meta-line');
    expect(wrapper.get('[data-testid="probe.count"]').attributes('data-slot')).toBeUndefined();
  });

  it('is quiet otherwise: no Destructive badge', () => {
    const quiet = head({ environment: 'staging', statements: [statement(false)] });
    expect(quiet.get('[data-testid="probe.count"]').text()).toBe('1 statement');
    expect(quiet.find('[data-testid="probe.destructiveBadge"]').exists()).toBe(false);
  });
});
