import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { h } from 'vue';

import { CommonListCard, CommonListRow } from '.';

// UI design pass §1b: a card with a title, a grey count and an optional ghost action, then rows; each row a lead, a
// title with facts under it, and badges or a chevron on the right.

describe('CommonListCard', () => {
  it('is a section named by its title, with the count, the action and the rows', () => {
    const card = mount(CommonListCard, {
      props: { title: 'Recent deploys', count: 4 },
      attrs: { 'data-testid': 'deploys' },
      slots: { action: () => h('button', 'See all'), default: () => h('ul', [h('li', 'one')]) },
    });
    expect((card.element as HTMLElement).tagName).toBe('SECTION');
    expect(card.attributes('data-testid')).toBe('deploys');
    const heading = card.get('h2');
    expect(card.attributes('aria-labelledby')).toBe(heading.attributes('id'));
    expect(heading.text()).toBe('Recent deploys4');
    expect(card.get('[data-slot="list-card-count"]').text()).toBe('4');
    expect(card.get('[data-slot="list-card-action"]').text()).toBe('See all');
    expect(card.get('li').text()).toBe('one');
  });

  it('leaves out the count and the action when there are none', () => {
    const card = mount(CommonListCard, { props: { title: 'Activity' } });
    expect(card.find('[data-slot="list-card-count"]').exists()).toBe(false);
    expect(card.find('[data-slot="list-card-action"]').exists()).toBe(false);
  });
});

describe('CommonListRow', () => {
  it('shows the lead, the title, the facts under it and what goes on the right', () => {
    const row = mount(CommonListRow, {
      props: { title: 'orders' },
      attrs: { 'data-testid': 'row' },
      slots: {
        lead: () => h('i', 'tile'),
        meta: () => h('span', 'staging-shop'),
        trailing: () => h('b', 'Passed'),
      },
    });
    expect((row.element as HTMLElement).tagName).toBe('DIV');
    expect(row.attributes('data-testid')).toBe('row');
    expect(row.get('[data-slot="list-row-lead"]').text()).toBe('tile');
    expect(row.get('[data-slot="list-row-title"]').text()).toBe('orders');
    expect(row.get('[data-slot="list-row-meta"]').text()).toBe('staging-shop');
    expect(row.get('[data-slot="list-row-trailing"]').text()).toBe('Passed');
    expect(row.find('svg').exists()).toBe(false);
  });

  it('is a button with a chevron when interactive', async () => {
    const row = mount(CommonListRow, { props: { title: 'orders', interactive: true } });
    expect((row.element as HTMLElement).tagName).toBe('BUTTON');
    expect(row.attributes('type')).toBe('button');
    expect(row.get('[data-slot="list-row-trailing"] svg').attributes('aria-hidden')).toBe('true');
    await row.trigger('click');
    expect(row.emitted('click')).toHaveLength(1);
  });
});
