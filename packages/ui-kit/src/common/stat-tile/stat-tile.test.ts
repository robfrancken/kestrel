import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { h } from 'vue';

import { CommonStatTile } from '.';

// UI design pass §1b, and board OutSite (the UI polish pass, 2026-12-24): a card with a short label above a big number,
// an optional badge or sparkline to the number's right, and an icon tile only when the caller passes one (a status).

describe('CommonStatTile', () => {
  it('shows the label above the number, what goes with it to its right, and the icon in its tile', () => {
    const tile = mount(CommonStatTile, {
      props: { value: 3, label: 'Databases' },
      attrs: { 'data-testid': 'home.stat.database' },
      slots: { icon: () => h('svg', { class: 'probe' }), default: () => 'All reachable' },
    });
    expect((tile.element as HTMLElement).tagName).toBe('DIV');
    expect(tile.attributes('data-testid')).toBe('home.stat.database');
    expect(tile.get('[data-slot="stat-tile-value"]').text()).toBe('3');
    expect(tile.get('[data-slot="stat-tile-label"]').text()).toBe('Databases');
    expect(tile.get('[data-slot="stat-tile-extra"]').text()).toBe('All reachable');
    const iconTile = tile.get('[data-slot="icon-tile"]');
    expect(iconTile.attributes('data-tone')).toBe('neutral');
    expect(iconTile.find('svg.probe').exists()).toBe(true);
    const parts = tile.findAll('[data-slot]').map((part) => part.attributes('data-slot'));
    expect(parts).toEqual([
      'stat-tile',
      'stat-tile-label',
      'icon-tile',
      'stat-tile-value',
      'stat-tile-extra',
    ]);
    expect(tile.get('[data-slot="stat-tile-label"]').attributes('title')).toBe('Databases');
  });

  it('has no icon tile unless the caller passes an icon', () => {
    const tile = mount(CommonStatTile, { props: { value: 42, label: 'Requests a minute', tone: 'success' } });
    expect(tile.find('[data-slot="icon-tile"]').exists()).toBe(false);
  });

  it('leaves out the extra line when there is nothing for it', () => {
    const tile = mount(CommonStatTile, { props: { value: '2', label: 'Commits behind' } });
    expect(tile.find('[data-slot="stat-tile-extra"]').exists()).toBe(false);
  });

  it('is a button with a chevron when interactive', async () => {
    const tile = mount(CommonStatTile, { props: { value: 1, label: 'Site running', interactive: true } });
    expect((tile.element as HTMLElement).tagName).toBe('BUTTON');
    expect(tile.attributes('type')).toBe('button');
    expect(tile.findAll('svg').length).toBe(1);
    await tile.trigger('click');
    expect(tile.emitted('click')).toHaveLength(1);
  });
});
