import { mount, shallowMount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import { cn, CommonDialogContent, CommonInput } from '../index';
import InnerDialogContent from '../ui/dialog/DialogContent.vue';
import InnerInput from '../ui/input/Input.vue';

// Behaviour the generated family tests don't pin (plan "Review Focus").
describe('wrapper behaviour', () => {
  it('leaves boolean props the consumer did not set to the inner part (no boolean casting)', () => {
    const unset = shallowMount(CommonDialogContent);
    expect(unset.findComponent(InnerDialogContent).props('showCloseButton')).toBe(true);
    const set = shallowMount(CommonDialogContent, { props: { showCloseButton: false } });
    expect(set.findComponent(InnerDialogContent).props('showCloseButton')).toBe(false);
  });

  it('round-trips v-model through the wrapper', async () => {
    const onUpdate = vi.fn();
    const wrapper = mount(CommonInput, { props: { modelValue: 'a', 'onUpdate:modelValue': onUpdate } });
    const input = wrapper.find('input');
    expect(input.element.value).toBe('a');
    await input.setValue('ab');
    expect(onUpdate).toHaveBeenCalledWith('ab');
    await wrapper.setProps({ modelValue: 'abc' });
    expect(input.element.value).toBe('abc');
  });

  it("lets the consumer's class beat a wrapper's default class", () => {
    const wrapper = shallowMount(CommonInput, { attrs: { class: 'h-12' } });
    const received = wrapper.findComponent(InnerInput).props('class');
    expect(received).toBe('h-12'); // the wrapper's cn('h-8', class) already drops its own conflicting default
    expect(cn('h-9', received)).toBe('h-12'); // and the inner part's cn() keeps it over shadcn's h-9
  });
});
