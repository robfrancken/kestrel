import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import CommonCard from './CommonCard.vue';

// UI design pass §1b: every group of content on an overview is a v2 card: white, the shape's card radius, a hairline
// ring and a soft shadow, not shadcn's border and padding.

describe('CommonCard', () => {
  it('draws the v2 card, and the consumer class wins', () => {
    const card = mount(CommonCard, { attrs: { class: 'py-2', 'data-testid': 'c' } });
    const classes = card.get('[data-slot="card"]').classes();
    expect(classes).toEqual(
      expect.arrayContaining(['rounded-xl', 'border-0', 'bg-background', 'dark:bg-card', 'py-2']),
    );
    // The radius follows data-shape, as the button's does (rounded-xl is --suite-radius-card).
    expect(classes.filter((name) => name.startsWith('rounded'))).toEqual(['rounded-xl']);
    expect(classes).not.toContain('py-4');
    expect(card.attributes('data-testid')).toBe('c');
  });
});
