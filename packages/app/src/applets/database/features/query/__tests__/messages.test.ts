import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { shallowRef } from 'vue';
import { createI18n } from 'vue-i18n';

import MessagesTab from '../components/MessagesTab.vue';
import type { StatementMessage } from '../composables/run-events';
import type { QueryTab } from '../composables/tab-controller';
import catalog from '../locales/en.json';

// #73: a statement that returned rows says "returned"; only writes say "affected".

function message(over: Partial<StatementMessage>): StatementMessage {
  return {
    index: 0,
    sql: 'SELECT 1',
    from: 0,
    to: 8,
    status: 'ok',
    durationMs: 3,
    rowsAffected: 1,
    notices: [],
    error: null,
    resultId: null,
    command: null,
    ...over,
  };
}

function render(messages: StatementMessage[]): string {
  const tab = { run: shallowRef({ messages }), jumpToMessage: () => undefined } as unknown as QueryTab;
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: catalog } });
  const wrapper = mount(MessagesTab, { props: { tab }, global: { plugins: [i18n] } });
  const out = wrapper.text();
  wrapper.unmount();
  return out;
}

describe('Messages row counts', () => {
  it('says rows returned for a statement that opened a result', () => {
    const out = render([message({ resultId: 'r1', command: 'SELECT', rowsAffected: 1 })]);
    expect(out).toContain('1 row returned');
    expect(out).not.toContain('affected');
  });

  it('says rows affected for a write', () => {
    const out = render([message({ sql: 'UPDATE t SET a = 1', command: 'UPDATE', rowsAffected: 3 })]);
    expect(out).toContain('3 rows affected');
  });
});

describe('running indicator', () => {
  it('is a static icon, not a looping animation', () => {
    const tab = {
      run: shallowRef({ messages: [message({ status: 'running' })] }),
      jumpToMessage: () => undefined,
    } as unknown as QueryTab;
    const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: catalog } });
    const wrapper = mount(MessagesTab, { props: { tab }, global: { plugins: [i18n] } });
    expect(wrapper.html()).not.toContain('animate-spin');
    expect(wrapper.text()).toContain(catalog.query.messages.status.running);
    wrapper.unmount();
  });
});
