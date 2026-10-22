import type { ServerProcess } from '@suite/contracts';
import { mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { createI18n } from 'vue-i18n';

import SessionDetail from '../components/SessionDetail.vue';
import SessionTree from '../components/SessionTree.vue';
import { sessionRows } from '../composables/tree';
import catalog from '../locales/en.json';

// Other sessions' text is someone else's (WP 5.10 plan §3): markup in it stays text, and bidi and control characters
// show as escapes, in the tree's rows and in the details.

const HOSTILE_QUERY = 'SELECT 1 /* <img src=x onerror="alert(1)" data-testid="injected"> */ \u202Edrop\u0000';
const hostile = (overrides: Partial<ServerProcess> = {}): ServerProcess => ({
  id: '4101',
  user: 'eve\u202Egnp.exe',
  database: 'shop',
  clientAddress: '10.0.0.9',
  applicationName: '<b data-testid="injected-app">app</b>',
  state: 'active',
  query: HOSTILE_QUERY,
  queryTruncated: true,
  backendStartedAt: null,
  queryStartedAt: null,
  durationMs: 10,
  wait: null,
  blockedBy: [],
  background: false,
  own: false,
  ...overrides,
});

const i18n = () => createI18n({ legacy: false, locale: 'en', messages: { en: catalog } });
let unmount: (() => void) | null = null;
beforeEach(() => {
  setActivePinia(createPinia());
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
});
afterEach(() => {
  unmount?.();
  unmount = null;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('hostile text from another session', () => {
  it('shows as inert text in the details, its controls visible, and says it was cut', () => {
    const wrapper = mount(SessionDetail, {
      props: { process: hostile(), blocking: [], why: () => null },
      global: { plugins: [i18n()] },
      attachTo: document.body,
    });
    unmount = () => wrapper.unmount();
    const query = wrapper.get('[data-testid="serverActivity.detail.query"]');
    expect(query.text()).toContain('<img src=x onerror="alert(1)"');
    expect(query.text()).toContain('\\u{202E}drop\\u{0000}');
    expect(query.text()).not.toContain('\u202E');
    expect(query.attributes('dir')).toBe('ltr');
    expect(wrapper.find('img').exists()).toBe(false);
    expect(document.querySelector('[data-testid="injected"]')).toBeNull();
    expect(wrapper.get('[data-testid="serverActivity.detail.fact.user"]').text()).toBe('eve\\u{202E}gnp.exe');
    expect(wrapper.find('[data-testid="serverActivity.detail.truncated"]').exists()).toBe(true);
  });

  it('shows as inert text in the tree, on one line', async () => {
    const process = hostile();
    const wrapper = mount(SessionTree, {
      props: {
        rows: sessionRows([process], { sort: { column: 'id', direction: 'asc' }, collapsed: new Set() }),
        selectedId: null,
        sort: { column: 'id', direction: 'asc' },
        why: () => null,
        mac: true,
      },
      global: { plugins: [i18n()] },
      attachTo: document.body,
    });
    unmount = () => wrapper.unmount();
    await nextTick();
    const row = wrapper.get('[data-testid="serverActivity.sessions.row"]');
    expect(row.text()).toContain('eve\\u{202E}gnp.exe');
    expect(row.text()).toContain('<b data-testid="injected-app">app</b>');
    expect(row.text()).toContain('\\u{202E}drop');
    expect(row.find('img').exists()).toBe(false);
    expect(row.find('b').exists()).toBe(false);
  });
});
