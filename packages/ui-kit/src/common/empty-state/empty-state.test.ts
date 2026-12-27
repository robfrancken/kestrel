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
    expect(page.get('h3').classes()).toEqual(
      expect.arrayContaining(['text-[calc(var(--suite-ui-font-size)*15/14)]', 'font-semibold']),
    );
    const panel = mount(CommonEmptyState, { props: { title: 'No snippets yet', size: 'panel' } });
    expect(panel.attributes('data-size')).toBe('panel');
    expect(panel.get('h3').classes()).toEqual(expect.arrayContaining(['text-sm', 'font-semibold']));
  });

  // The UI polish pass (2026-12-24): board PatEmpty centres the tile, the name, the heading and the action.
  it('centres what it holds in its box', () => {
    const empty = mount(CommonEmptyState, { props: { title: 'No sites yet' } });
    expect(empty.classes()).toEqual(
      expect.arrayContaining(['items-center', 'justify-center', 'text-center']),
    );
  });

  // An empty state inline in a page's flow, under the page's title, keeps to the title's left edge.
  it("keeps to its box's start edge when it sits inline in a page", () => {
    const empty = mount(CommonEmptyState, {
      props: { title: 'Sign in to see the pull requests you can test', align: 'start' },
      slots: { actions: () => h(CommonButton, () => 'Sign in') },
    });
    expect(empty.attributes('data-align')).toBe('start');
    expect(empty.classes()).toContain('items-start');
    expect(empty.classes()).not.toContain('text-center');
    expect(empty.get('[data-slot="empty-state-actions"]').classes()).not.toContain('justify-center');
  });

  // Board PatEmpty v2: a 52px grey tile and the applet's name lead it (no colour per applet, principle 8).
  it('leads with the tile and the applet name when given', () => {
    const empty = mount(CommonEmptyState, {
      props: { title: 'No databases yet', eyebrow: 'Databases' },
      slots: { icon: () => h('svg') },
    });
    const tile = empty.get('[data-slot="icon-tile"]');
    expect(tile.attributes('data-tone')).toBe('neutral');
    expect(tile.attributes('style')).toContain('width: 52px');
    expect(empty.get('[data-slot="empty-state-eyebrow"]').text()).toBe('Databases');
    expect(
      mount(CommonEmptyState, { props: { title: 'x' } })
        .find('[data-slot="icon-tile"]')
        .exists(),
    ).toBe(false);
  });
});
