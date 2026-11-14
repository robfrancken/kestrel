import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { h } from 'vue';

import { CommonStatTile } from '.';

// UI design pass §1b: a card with an icon tile, a big number, a short label and an optional badge or sparkline.

describe('CommonStatTile', () => {
  it('shows the number, the label and what goes under them, with the icon in its tile', () => {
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
  });

  // UI design pass, "Icon tiles: only where they carry meaning": a tile without an icon is a number and a label.
  it('draws no icon tile without an icon', () => {
    const tile = mount(CommonStatTile, { props: { value: 13, label: 'Security updates' } });
    expect(tile.find('[data-slot="icon-tile"]').exists()).toBe(false);
    expect(tile.get('[data-slot="stat-tile-value"]').text()).toBe('13');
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
