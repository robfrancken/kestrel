import { shallowMount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import InnerAction from '#ui-kit/ui/alert-dialog/AlertDialogAction.vue';
import InnerCancel from '#ui-kit/ui/alert-dialog/AlertDialogCancel.vue';
import CommonAlertDialogAction from './CommonAlertDialogAction.vue';
import CommonAlertDialogCancel from './CommonAlertDialogCancel.vue';

// The UI polish pass (2026-12-24): the main button and Cancel stand the same height, the small size of every dialog
// footer.

describe('CommonAlertDialogAction', () => {
  it('hands the inner action the small size, as Cancel has, and the consumer class still wins', () => {
    const action = shallowMount(CommonAlertDialogAction, { attrs: { class: 'mt-0' } });
    const classes = String(action.findComponent(InnerAction).props('class')).split(' ');
    expect(classes).toEqual(expect.arrayContaining(['h-8', 'px-3', 'mt-0']));
    expect(classes).not.toContain('h-9');
    action.unmount();

    const cancel = shallowMount(CommonAlertDialogCancel);
    expect(String(cancel.findComponent(InnerCancel).props('class')).split(' ')).toContain('h-8');
    cancel.unmount();
  });
});
