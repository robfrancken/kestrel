import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { h } from 'vue';

import { CommonButton } from '../button';
import { CommonNotice } from '.';

// UI design pass (UI-1b, the v2 alert strip of §1b): at most one notice at the top of a page, a soft tint with an icon
// and one line in the tone's colour, and at most one button. No border.

describe('CommonNotice', () => {
  it.each([
    ['needsYou', 'bg-warning-soft', 'text-warning'],
    ['failed', 'bg-danger-soft', 'text-danger'],
    ['info', 'bg-neutral-soft', 'text-text-2'],
  ] as const)('tints a %s notice and draws its icon and line in the tone', (tone, tint, text) => {
    const notice = mount(CommonNotice, { props: { tone }, slots: { default: () => 'The deploy failed.' } });
    expect(notice.classes()).toEqual(expect.arrayContaining([tint, text]));
    expect(notice.classes().some((name) => name.startsWith('border'))).toBe(false);
    expect(notice.get('[data-slot="notice-icon"]').attributes('aria-hidden')).toBe('true');
  });

  it('is an info notice by default, announced politely', () => {
    const notice = mount(CommonNotice, { slots: { default: () => 'Sync is paused.' } });
    expect(notice.attributes('data-tone')).toBe('info');
    expect(notice.attributes('role')).toBe('status');
    expect(notice.text()).toBe('Sync is paused.');
  });

  it('shows its one action after the sentence, and nothing when there is none', () => {
    const withAction = mount(CommonNotice, {
      props: { tone: 'failed' },
      slots: {
        default: () => 'The deploy to Production failed.',
        action: () => h(CommonButton, { variant: 'outline' }, () => 'See what happened'),
      },
    });
    expect(withAction.get('[data-slot="notice-action"]').text()).toBe('See what happened');
    expect(withAction.text()).toBe('The deploy to Production failed.See what happened');
    const without = mount(CommonNotice, { slots: { default: () => 'x' } });
    expect(without.find('[data-slot="notice-action"]').exists()).toBe(false);
  });
});
