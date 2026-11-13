import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { h } from 'vue';

import { CommonTabs, CommonTabsList, CommonTabsTrigger } from '.';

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
    expect(tab.classes()).toEqual(
      expect.arrayContaining(['rounded-[9px]', 'data-[state=active]:bg-background']),
    );
    expect(tab.classes()).not.toContain('border-b-2');
  });

  it('keeps the hairline by default', () => {
    const wrapper = tabs();
    expect(wrapper.get('[data-testid="list"]').classes()).toContain('border-b');
    expect(wrapper.get('[data-testid="tab.data"]').classes()).toContain('border-b-2');
  });
});
