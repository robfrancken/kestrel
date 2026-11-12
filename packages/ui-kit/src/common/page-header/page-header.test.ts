import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { h } from 'vue';

import { CommonDropdownMenuItem } from '../dropdown-menu';
import { CommonStatusLine } from '../status-line';
import { CommonPageHeader, CommonPageHeaderAction } from '.';

// UI design pass (UI-1b): every page starts the same way. Where you are, the title, one line of status in words, and
// one main button on the right, near-black; the secondary actions sit in a ··· menu beside it. At narrow widths the
// actions wrap under the title.

afterEach(() => {
  document.body.innerHTML = '';
});

const header = (slots: Record<string, () => unknown>, props: Record<string, unknown> = {}) =>
  mount(CommonPageHeader, {
    props: { title: 'shop', ...props },
    attrs: { 'data-testid': 'home.header' },
    slots,
    attachTo: document.body,
  });

describe('CommonPageHeader', () => {
  it('shows the title as the page heading, with its breadcrumb and status line', () => {
    const wrapper = header({
      breadcrumb: () => h('nav', { 'aria-label': 'Breadcrumb' }, 'Settings › General'),
      status: () => h(CommonStatusLine, { tone: 'success' }, () => 'Everything is up to date'),
    });
    expect(wrapper.find('header').exists()).toBe(true);
    expect(wrapper.get('h1').text()).toBe('shop');
    expect(wrapper.get('[data-slot="page-header-breadcrumb"]').text()).toBe('Settings › General');
    expect(wrapper.get('[data-slot="page-header-status"]').text()).toBe('Everything is up to date');
    expect(wrapper.attributes('data-testid')).toBe('home.header');
  });

  it('takes the title from a slot too, and leaves out the parts it was not given', () => {
    const wrapper = mount(CommonPageHeader, { slots: { title: () => 'Protected environments' } });
    expect(wrapper.get('h1').text()).toBe('Protected environments');
    for (const part of ['breadcrumb', 'status', 'actions'])
      expect(wrapper.find(`[data-slot="page-header-${part}"]`).exists()).toBe(false);
    expect(wrapper.find('button').exists()).toBe(false);
  });

  it('puts the actions on the right, wrapping under the title when the page is narrow', () => {
    const wrapper = header({ actions: () => h(CommonPageHeaderAction, null, () => 'Deploy') });
    expect(wrapper.classes()).toContain('flex-wrap');
    expect(wrapper.get('[data-slot="page-header-actions"]').text()).toBe('Deploy');
  });

  it('opens a ··· menu of the secondary actions, named for screen readers', async () => {
    const wrapper = header(
      { menu: () => h(CommonDropdownMenuItem, null, () => 'Rename project') },
      { menuLabel: 'More actions for shop' },
    );
    const more = wrapper.get('[data-testid="home.header.more"]');
    expect(more.attributes('aria-label')).toBe('More actions for shop');
    expect(more.attributes('aria-haspopup')).toBe('menu');
    expect(document.body.textContent).not.toContain('Rename project');
    await more.trigger('pointerdown', { button: 0, ctrlKey: false });
    await more.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(document.body.textContent).toContain('Rename project');
  });

  it('names the ··· menu "More actions" when not told otherwise', () => {
    const wrapper = header({ menu: () => h(CommonDropdownMenuItem, null, () => 'Rename') });
    expect(wrapper.get('[data-testid="home.header.more"]').attributes('aria-label')).toBe('More actions');
  });
});

describe('CommonPageHeaderAction', () => {
  it('is a near-black button that keeps the consumer class and attributes', async () => {
    const clicks: unknown[] = [];
    const wrapper = mount(CommonPageHeaderAction, {
      attrs: { class: 'ml-2', 'data-testid': 'home.deploy', onClick: (event: unknown) => clicks.push(event) },
      slots: { default: () => 'Deploy' },
    });
    const button = wrapper.get('button');
    expect(button.classes()).toEqual(expect.arrayContaining(['bg-text', 'text-surface-1', 'ml-2']));
    expect(button.classes()).not.toContain('bg-primary');
    expect(button.attributes('data-testid')).toBe('home.deploy');
    await button.trigger('click');
    expect(clicks).toHaveLength(1);
  });
});
