import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import { CommonMoreFold } from '.';

// UI design pass (UI-1b): rarely used settings fold under a quiet "More: …" disclosure that names what's inside. It is
// a real button, so Enter and Space open it, and it says whether it is open.

const LABEL = 'More: SSH keep-alive, sessions per connection';

const fold = (props: Record<string, unknown> = {}) =>
  mount(CommonMoreFold, {
    props: { label: LABEL, ...props },
    attrs: { 'data-testid': 'settings.nebula.more' },
    slots: { default: () => 'Keep-alive interval' },
    attachTo: document.body,
  });

describe('CommonMoreFold', () => {
  it('names what is inside and starts closed', () => {
    const wrapper = fold();
    const toggle = wrapper.get('button');
    expect(toggle.text()).toBe(LABEL);
    expect(toggle.attributes('type')).toBe('button');
    expect(toggle.attributes('aria-expanded')).toBe('false');
    expect(wrapper.text()).not.toContain('Keep-alive interval');
    wrapper.unmount();
  });

  it('opens and closes from its button, which the content names as its controller', async () => {
    const wrapper = fold();
    const toggle = wrapper.get('button');
    await toggle.trigger('click');
    await flushPromises();
    expect(toggle.attributes('aria-expanded')).toBe('true');
    const content = wrapper.get('[data-slot="more-fold-content"]');
    expect(content.text()).toBe('Keep-alive interval');
    expect(toggle.attributes('aria-controls')).toBe(content.attributes('id'));
    expect(wrapper.emitted('update:open')).toEqual([[true]]);
    await toggle.trigger('click');
    await flushPromises();
    expect(toggle.attributes('aria-expanded')).toBe('false');
    wrapper.unmount();
  });

  it('can start open', () => {
    const wrapper = fold({ open: true });
    expect(wrapper.get('button').attributes('aria-expanded')).toBe('true');
    expect(wrapper.text()).toContain('Keep-alive interval');
    wrapper.unmount();
  });

  it('gives its button a test id under the fold’s own', () => {
    const wrapper = fold();
    expect(wrapper.attributes('data-testid')).toBe('settings.nebula.more');
    expect(wrapper.get('button').attributes('data-testid')).toBe('settings.nebula.more.toggle');
    wrapper.unmount();
  });

  // The UI polish pass (2026-12-24; board NebAdd): "More  TLS  Port  SQL on connect", the button naming what's inside
  // as quiet words after it (calm-UI pass: no chips).
  it('names what is inside in words on its button, when given', () => {
    const wrapper = fold({ label: 'More', chips: ['TLS', 'Port'] });
    const button = wrapper.get('button');
    expect(button.findAll('[data-slot="more-fold-name"]').map((name) => name.text())).toEqual([
      'TLS',
      'Port',
    ]);
    expect(button.get('[data-slot="more-fold-names"]').text()).toBe('TLS, Port');
    expect(button.find('[data-slot="chip"]').exists()).toBe(false);
    expect(button.text()).toBe('MoreTLS, Port');
    expect(fold().get('button').find('[data-slot="more-fold-names"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
