import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { h } from 'vue';
import { createI18n } from 'vue-i18n';

import en from '#app/shell/locales/en.json';
import { executionDanger } from '#app/shared/execution-danger';
import ExecutionConfirmHead from '../ExecutionConfirmHead.vue';

// The head of every dialog that asks before SQL runs (UI-33, board PatDialogs: Production): one rule for how loudly it
// warns, a shield tile, the question, and the environment, the statement count and "Destructive" as badges.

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

function head(props: Record<string, unknown>) {
  return mount(ExecutionConfirmHead, {
    props: { testIdPrefix: 'probe', ...props },
    slots: { default: () => h('h2', { 'data-testid': 'probe.title' }, 'Run 3 statements?') },
    global: { plugins: [i18n] },
  });
}

describe('ExecutionConfirmHead', () => {
  it('draws a red shield, the question, and the three badges for a destructive statement on production', () => {
    const wrapper = head({
      environment: 'production',
      statements: [statement(true), statement(false), statement(false)],
    });
    const tile = wrapper.get('[data-testid="probe.tile"]');
    expect(tile.attributes('data-tone')).toBe('danger');
    expect(wrapper.get('[data-testid="probe.title"]').text()).toBe('Run 3 statements?');
    expect(
      wrapper
        .find('[data-testid="probe.environment"] [data-testid="shared.environmentBadge.production"]')
        .exists(),
    ).toBe(true);
    expect(wrapper.get('[data-testid="probe.count"]').text()).toBe('3 statements');
    expect(wrapper.get('[data-testid="probe.destructiveBadge"]').text()).toBe('Destructive');
    // The question sits between the tile and the badges.
    const order = wrapper.findAll('[data-testid^="probe."]').map((el) => el.attributes('data-testid'));
    expect(order.indexOf('probe.tile')).toBeLessThan(order.indexOf('probe.title'));
    expect(order.indexOf('probe.title')).toBeLessThan(order.indexOf('probe.badges'));
  });

  it('is quiet otherwise: no Destructive badge, and the tile in the given applet accent, else blue', () => {
    const quiet = head({ environment: 'staging', statements: [statement(false)], applet: 'database' });
    expect(quiet.get('[data-testid="probe.tile"]').attributes('data-applet')).toBe('database');
    expect(quiet.get('[data-testid="probe.count"]').text()).toBe('1 statement');
    expect(quiet.find('[data-testid="probe.destructiveBadge"]').exists()).toBe(false);
    const info = head({ environment: 'staging', statements: [statement(false)] });
    expect(info.get('[data-testid="probe.tile"]').attributes('data-tone')).toBe('info');
  });
});
