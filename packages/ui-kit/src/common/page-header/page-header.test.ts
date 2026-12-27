import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { h } from 'vue';

import { CommonDropdownMenuItem } from '../dropdown-menu';
import { CommonStatusLine } from '../status-line';
import { CommonButton } from '../button';
import { CommonPageHeader } from '.';

// UI design pass (UI-1b): every page starts the same way. Where you are, the title, one line of status in words, and
// one main button on the right; the secondary actions sit in a ··· menu beside it. At narrow widths the actions wrap
// under the title.

afterEach(() => {
  document.body.innerHTML = '';
});

const header = (slots: Record<string, () => unknown>, props: Record<string, unknown> = {}) =>
  mount(CommonPageHeader, {
    props: { title: 'shop', menuLabel: 'More actions', ...props },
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

  // UI design pass v2 (section 1b): a page may lead with its icon tile, to the left of the title and the status.
  it('puts the lead slot before the title and status, and leaves it out when not given', () => {
    const wrapper = header({
      lead: () => h('span', { 'data-testid': 'tile' }),
      status: () => 'Live',
    });
    const lead = wrapper.get('[data-slot="page-header-lead"]');
    expect(lead.find('[data-testid="tile"]').exists()).toBe(true);
    expect(lead.element.nextElementSibling?.querySelector('h1')).not.toBeNull();
    expect(header({}).find('[data-slot="page-header-lead"]').exists()).toBe(false);
  });

  it('takes the title from a slot too, and leaves out the parts it was not given', () => {
    const wrapper = mount(CommonPageHeader, {
      props: { menuLabel: 'More actions' },
      slots: { title: () => 'Protected environments' },
    });
    expect(wrapper.get('h1').text()).toBe('Protected environments');
    for (const part of ['breadcrumb', 'status', 'actions'])
      expect(wrapper.find(`[data-slot="page-header-${part}"]`).exists()).toBe(false);
    expect(wrapper.find('button').exists()).toBe(false);
  });

  it('puts the actions on the right, wrapping under the title when the page is narrow', () => {
    const wrapper = header({ actions: () => h(CommonButton, null, () => 'Deploy') });
    expect(wrapper.classes()).toContain('flex-wrap');
    expect(wrapper.get('[data-slot="page-header-actions"]').text()).toBe('Deploy');
  });

  // The UI polish pass (2026-12-24): boards ComRun, ComResults and OutSite draw ··· just before the main button, after
  // any other action ("Stop ··· Open"), in the reading order too.
  it('puts the ··· menu just before the last action, the main one', () => {
    const order = (actions: () => unknown) =>
      header({ actions, menu: () => h(CommonDropdownMenuItem, null, () => 'Rename project') })
        .get('[data-slot="page-header-actions"]')
        .findAll('button')
        .map((button) => button.attributes('aria-label') ?? button.text());
    expect(order(() => h(CommonButton, null, () => 'Open'))).toEqual(['More actions', 'Open']);
    expect(
      order(() => [h(CommonButton, null, () => 'Stop'), null, h(CommonButton, null, () => 'Open')]),
    ).toEqual(['Stop', 'More actions', 'Open']);
    expect(order(() => [])).toEqual(['More actions']);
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
});
