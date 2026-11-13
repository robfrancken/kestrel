import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { h } from 'vue';

import { CommonButton } from '../button';
import { CommonEmptyState } from '.';

// UI design pass, board "Empty states" (UI-14): a short heading, one sentence on what goes here, one main action (a
// second only where the board shows one), and an optional quiet line under them. No illustration.

describe('CommonEmptyState', () => {
  it('shows the heading, then the sentence, as a heading and a paragraph', () => {
    const empty = mount(CommonEmptyState, {
      props: { title: 'No databases yet' },
      slots: { default: () => 'Add one to browse its tables and run queries.' },
    });
    expect(empty.get('h3').text()).toBe('No databases yet');
    expect(empty.get('[data-slot="empty-state-description"]').element.tagName).toBe('P');
    expect(empty.text()).toBe('No databases yet' + 'Add one to browse its tables and run queries.');
    expect(empty.find('svg').exists()).toBe(false);
  });

  it('puts its actions under the sentence and its quiet line last, and leaves out what is not given', () => {
    const empty = mount(CommonEmptyState, {
      props: { title: 'No databases yet' },
      slots: {
        default: () => 'Add one.',
        actions: () => h(CommonButton, () => 'Add a database'),
        footnote: () => 'Found 4 in another app.',
      },
    });
    const parts = empty.findAll('[data-slot]').map((part) => part.attributes('data-slot'));
    expect(parts).toEqual([
      'empty-state',
      'empty-state-description',
      'empty-state-actions',
      'button',
      'empty-state-footnote',
    ]);
    const bare = mount(CommonEmptyState, { props: { title: 'Nothing matches' } });
    expect(bare.find('[data-slot="empty-state-description"]').exists()).toBe(false);
    expect(bare.find('[data-slot="empty-state-actions"]').exists()).toBe(false);
    expect(bare.find('[data-slot="empty-state-footnote"]').exists()).toBe(false);
  });

  it('is a page’s by default, and a panel’s smaller when asked', () => {
    const page = mount(CommonEmptyState, { props: { title: 'No sites yet' } });
    expect(page.attributes('data-size')).toBe('page');
    expect(page.get('h3').classes()).toContain('font-semibold');
    const panel = mount(CommonEmptyState, { props: { title: 'No snippets yet', size: 'panel' } });
    expect(panel.attributes('data-size')).toBe('panel');
    expect(panel.get('h3').classes()).toContain('text-title');
  });

  // Board PatEmpty v2: a 52px tile in the applet's accent and the applet's name lead it.
  it('leads with the tile and the applet name when given', () => {
    const empty = mount(CommonEmptyState, {
      props: { title: 'No databases yet', applet: 'database', eyebrow: 'Databases' },
      slots: { icon: () => h('svg') },
    });
    const tile = empty.get('[data-slot="icon-tile"]');
    expect(tile.attributes('data-applet')).toBe('database');
    expect(tile.attributes('style')).toContain('width: 52px');
    expect(empty.get('[data-slot="empty-state-eyebrow"]').text()).toBe('Databases');
    expect(
      mount(CommonEmptyState, { props: { title: 'x' } })
        .find('[data-slot="icon-tile"]')
        .exists(),
    ).toBe(false);
  });
});
