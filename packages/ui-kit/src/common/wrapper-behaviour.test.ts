import { mount, shallowMount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { defineComponent, h, shallowRef } from 'vue';

import { cn, CommonDialogContent, CommonForm, CommonInput } from '../index';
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
    const received = String(wrapper.findComponent(InnerInput).props('class')).split(' ');
    // The wrapper's cn('h-8 …', class) already drops its own conflicting default, keeping the others.
    expect(received).toContain('h-12');
    expect(received).not.toContain('h-8');
    // And the inner part's cn() keeps it over shadcn's h-9.
    expect(cn('h-9', received).split(' ')).toEqual(expect.arrayContaining(['h-12']));
    expect(cn('h-9', received).split(' ')).not.toContain('h-9');
  });

  // WP 0.3 criterion 2: a render-function wrapper (CommonForm wraps vee-validate's <Form>) must forward the
  // inner part's exposed API, not just props, attrs, events and slots.
  it("re-exposes a render-function wrapper's inner API through a template ref", () => {
    const form = shallowRef<Record<string, unknown> | null>(null);
    const host = mount(defineComponent({ setup: () => () => h(CommonForm, { ref: form }) }));
    expect(host.find('form').exists()).toBe(true);
    const exposed = form.value;
    expect(exposed).not.toBeNull();
    expect(typeof exposed?.['validate']).toBe('function'); // vee-validate exposes validate/setErrors/values
    expect(typeof exposed?.['setErrors']).toBe('function');
    expect(exposed?.['values']).toEqual({});
    expect('notExposedByTheInnerPart' in (exposed as object)).toBe(false);
    host.unmount();
  });
});
