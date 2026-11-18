import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { h } from 'vue';

import { CommonTabs, CommonTabsContent, CommonTabsList, CommonTabsTrigger } from '.';

// UI design pass §1b: the tabs on an object's page are segmented, a grey track with the current tab raised in white.
// Without the variant, tabs stay on their hairline.

const tabs = (variant?: 'segmented' | 'line') =>
  mount(CommonTabs, {
    props: { defaultValue: 'data' },
    slots: {
      default: () =>
        h(CommonTabsList, { variant, 'data-testid': 'list' }, () => [
          h(CommonTabsTrigger, { value: 'data', 'data-testid': 'tab.data' }, () => 'Data'),
          h(CommonTabsTrigger, { value: 'structure' }, () => 'Structure'),
        ]),
    },
  });

describe('CommonTabsList variant', () => {
  it('draws a grey track with raised tabs when segmented', () => {
    const wrapper = tabs('segmented');
    const list = wrapper.get('[data-testid="list"]');
    expect(list.attributes('data-variant')).toBe('segmented');
    expect(list.classes()).toEqual(expect.arrayContaining(['bg-neutral-soft', 'rounded-[12px]']));
    expect(list.classes()).not.toContain('border-b');
    const tab = wrapper.get('[data-testid="tab.data"]');
    expect(tab.classes()).toEqual(expect.arrayContaining(['rounded-[9px]', 'segment-chosen:bg-background']));
    expect(tab.classes()).not.toContain('border-b-2');
  });

  it('keeps the hairline by default', () => {
    const wrapper = tabs();
    expect(wrapper.get('[data-testid="list"]').classes()).toContain('border-b');
    expect(wrapper.get('[data-testid="tab.data"]').classes()).toContain('border-b-2');
  });
});

// UI hunt 3 (#9): a tab panel is a Tab stop (reka gives it tabindex 0), and the part draws `outline-none`, so focus on
// it showed nothing. It now draws the kit's ring when focused from the keyboard, inside its edge, as its container
// clips what lies outside. Nothing else about the panel changes.
describe('CommonTabsContent focus', () => {
  it('shows a ring inside its edge when focused from the keyboard', () => {
    const wrapper = mount(CommonTabs, {
      props: { defaultValue: 'data' },
      slots: {
        default: () => [
          h(CommonTabsList, () => [h(CommonTabsTrigger, { value: 'data' }, () => 'Data')]),
          h(CommonTabsContent, { value: 'data', class: 'px-8', 'data-testid': 'panel' }, () => 'rows'),
        ],
      },
    });
    const panel = wrapper.get('[data-testid="panel"]');
    expect(panel.attributes('tabindex')).toBe('0');
    expect(panel.classes()).toEqual(
      expect.arrayContaining([
        'focus-visible:ring-3',
        'focus-visible:ring-inset',
        'focus-visible:ring-ring/50',
        'outline-none',
        'flex-1',
        'px-8',
      ]),
    );
  });
});
