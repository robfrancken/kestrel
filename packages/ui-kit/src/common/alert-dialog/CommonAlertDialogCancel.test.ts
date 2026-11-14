import { shallowMount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import Inner from '#ui-kit/ui/alert-dialog/AlertDialogCancel.vue';
import CommonAlertDialogCancel from './CommonAlertDialogCancel.vue';

// UI-12 item 1: one look for backing out. Cancel is the secondary soft-grey button, never shadcn's outline one.

describe('CommonAlertDialogCancel', () => {
  it('hands the inner Cancel the secondary look, and the consumer class still wins', () => {
    const wrapper = shallowMount(CommonAlertDialogCancel, { attrs: { class: 'mt-0' } });
    const classes = String(wrapper.findComponent(Inner).props('class')).split(' ');
    expect(classes).toEqual(
      expect.arrayContaining(['bg-surface-3', 'text-text', 'border-transparent', 'mt-0']),
    );
    expect(classes).not.toContain('bg-background');
    wrapper.unmount();
  });
});
