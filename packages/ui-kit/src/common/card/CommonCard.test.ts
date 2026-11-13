import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import CommonCard from './CommonCard.vue';

// UI design pass §1b: every group of content on an overview is a v2 card: white, radius 14px, a hairline ring and a
// soft shadow, not shadcn's border and padding.

describe('CommonCard', () => {
  it('draws the v2 card, and the consumer class wins', () => {
    const card = mount(CommonCard, { attrs: { class: 'py-2', 'data-testid': 'c' } });
    const classes = card.get('[data-slot="card"]').classes();
    expect(classes).toEqual(
      expect.arrayContaining(['rounded-[14px]', 'border-0', 'bg-background', 'dark:bg-card', 'py-2']),
    );
    expect(classes).not.toContain('rounded-xl');
    expect(classes).not.toContain('py-4');
    expect(card.attributes('data-testid')).toBe('c');
  });
});
