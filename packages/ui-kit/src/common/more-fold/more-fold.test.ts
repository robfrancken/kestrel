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

  it('comes in a smaller size, for a fold under a line of help', () => {
    const toggle = fold({ size: 'xs' }).get('button');
    expect(toggle.attributes('data-size')).toBe('xs');
    expect(toggle.classes()).toContain('text-xs');
    expect(fold().get('button').classes()).toContain('text-sm');
  });

  it('gives its button a test id under the fold’s own', () => {
    const wrapper = fold();
    expect(wrapper.attributes('data-testid')).toBe('settings.nebula.more');
    expect(wrapper.get('button').attributes('data-testid')).toBe('settings.nebula.more.toggle');
    wrapper.unmount();
  });
});
