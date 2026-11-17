import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { h } from 'vue';

import { CommonToggleGroup, CommonToggleGroupItem } from '.';

// UI hunt 2026-11-15, item 5: shadcn's selected toggle (bg-accent, the same text) barely showed against its
// background. The selected item is now raised like a segmented tab: the surface, a hairline ring and the full text,
// with the others in the second text step.

const RAISED = [
  'data-[state=on]:bg-background',
  'data-[state=on]:text-text',
  'data-[state=on]:shadow-[0_0_0_1px_var(--border),0_1px_2px_var(--line-faint)]',
  'dark:data-[state=on]:bg-surface-3',
];

const group = (variant?: 'outline') =>
  mount(CommonToggleGroup, {
    props: { type: 'single', modelValue: 'web', variant },
    slots: {
      default: () => [
        h(CommonToggleGroupItem, { value: 'web', class: 'px-3 text-xs', 'data-testid': 'web' }, () => 'web'),
        h(CommonToggleGroupItem, { value: 'queue', 'data-testid': 'queue' }, () => 'queue'),
      ],
    },
  });

describe('CommonToggleGroupItem selected state', () => {
  it.each([undefined, 'outline'] as const)(
    'raises the selected item like a segmented tab (variant %s)',
    (variant) => {
      const wrapper = group(variant);
      const web = wrapper.get('[data-testid="web"]');
      expect(web.attributes('data-state')).toBe('on');
      expect(web.classes()).toEqual(expect.arrayContaining(RAISED));
      expect(web.classes()).not.toContain('data-[state=on]:bg-accent');
      expect(web.classes()).not.toContain('data-[state=on]:text-accent-foreground');
    },
  );

  it('draws the others in the second text step, full text on hover', () => {
    const queue = group('outline').get('[data-testid="queue"]');
    expect(queue.attributes('data-state')).toBe('off');
    expect(queue.classes()).toEqual(expect.arrayContaining(['text-text-2', 'hover:text-text']));
    expect(queue.classes()).not.toContain('hover:text-muted-foreground');
    expect(queue.classes()).not.toContain('hover:text-accent-foreground');
  });

  it('keeps the consumer’s classes', () => {
    expect(group('outline').get('[data-testid="web"]').classes()).toEqual(
      expect.arrayContaining(['px-3', 'text-xs']),
    );
  });
});
