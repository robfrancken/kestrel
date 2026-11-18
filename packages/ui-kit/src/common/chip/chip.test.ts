import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { h } from 'vue';

import { CommonChip } from '.';

// UI design pass §1b: a fact is a small grey tag, optionally in mono.

describe('CommonChip', () => {
  it('shows its words in a grey tag and keeps the consumer attributes', () => {
    const chip = mount(CommonChip, {
      attrs: { 'data-testid': 'x.host' },
      slots: { default: () => 'shop.localhost' },
    });
    expect(chip.text()).toBe('shop.localhost');
    expect(chip.attributes('data-testid')).toBe('x.host');
    expect(chip.classes()).toEqual(expect.arrayContaining(['bg-neutral-soft', 'text-text-2']));
    expect(chip.classes()).not.toContain('font-mono');
  });

  it('sets a path or a SHA in mono', () => {
    expect(mount(CommonChip, { props: { mono: true } }).classes()).toContain('font-mono');
  });
});

// UI hunt 4 (#4): a long label ran past the chip's fill with no ellipsis and no way to read it. The chip's words now
// truncate inside the fill, and a cut label shows its full text as the chip's title; a label that fits is unchanged.
describe('CommonChip with a long label', () => {
  const NAME = 'Customer analytics warehouse (read replica, eu-west-1, nightly refresh)';

  it('puts its words in a span that truncates, leaving an icon or an element as they are', () => {
    const chip = mount(CommonChip, {
      slots: { default: () => [h('svg', { 'data-icon': '' }), NAME, h('b', 'own')] },
    });
    const children = [...(chip.element as HTMLElement).children];
    expect(children.map((child) => child.tagName.toLowerCase())).toEqual(['svg', 'span', 'b']);
    expect(chip.get('span > span').classes()).toEqual(expect.arrayContaining(['min-w-0', 'truncate']));
    expect(chip.get('span > span').text()).toBe(NAME);
  });

  it('shows the full text as its title when the words are cut, and none when they fit', async () => {
    const chip = mount(CommonChip, { slots: { default: () => NAME } });
    const words = chip.get('span > span').element as HTMLElement;
    Object.defineProperty(words, 'clientWidth', { configurable: true, value: 120 });
    Object.defineProperty(words, 'scrollWidth', { configurable: true, value: 120 });
    await chip.trigger('pointerenter');
    expect(chip.attributes('title')).toBeUndefined();
    Object.defineProperty(words, 'scrollWidth', { configurable: true, value: 400 });
    await chip.trigger('pointerenter');
    expect(chip.attributes('title')).toBe(NAME);
  });

  it('keeps a title the consumer gave it', async () => {
    const chip = mount(CommonChip, {
      attrs: { title: 'root@db.example.com' },
      slots: { default: () => NAME },
    });
    const words = chip.get('span > span').element as HTMLElement;
    Object.defineProperty(words, 'scrollWidth', { configurable: true, value: 400 });
    await chip.trigger('pointerenter');
    expect(chip.attributes('title')).toBe('root@db.example.com');
  });
});
