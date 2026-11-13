import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { defineComponent, h, ref } from 'vue';

import { CommonTypeToConfirm } from '.';

// UI design pass, UI-33 (board PatDialogs, Production): a field to type a name before a dangerous action, with its
// label, a red ring until the text matches, and an N/M counter.

function harness(expected = 'prod-eu', initial = '') {
  const model = ref(initial);
  const wrapper = mount(
    defineComponent({
      setup: () => () =>
        h(CommonTypeToConfirm, {
          expected,
          label: `Type ${expected} to confirm`,
          modelValue: model.value,
          'onUpdate:modelValue': (value: string) => (model.value = value),
          'data-testid': 'probe.typed',
          placeholder: expected,
        }),
    }),
    { attachTo: document.body },
  );
  return { wrapper, model };
}

describe('CommonTypeToConfirm', () => {
  it('labels its input, and puts the consumer’s attributes on the input', () => {
    const { wrapper } = harness();
    const input = wrapper.get('input');
    expect(input.attributes('data-testid')).toBe('probe.typed');
    expect(input.attributes('placeholder')).toBe('prod-eu');
    expect(input.attributes('autocomplete')).toBe('off');
    expect(input.attributes('spellcheck')).toBe('false');
    expect(wrapper.get(`label[for="${input.attributes('id')}"]`).text()).toBe('Type prod-eu to confirm');
    wrapper.unmount();
  });

  it('counts what was typed against what must be, and emits each change', async () => {
    const { wrapper, model } = harness();
    expect(wrapper.get('[data-slot="type-to-confirm-count"]').text()).toBe('0/7');
    await wrapper.get('input').setValue('prod-e');
    expect(model.value).toBe('prod-e');
    expect(wrapper.get('[data-slot="type-to-confirm-count"]').text()).toBe('6/7');
    wrapper.unmount();
  });

  it('is ringed red until the text matches exactly, then says it matches', async () => {
    const { wrapper } = harness();
    const root = () => wrapper.get('[data-slot="type-to-confirm"]');
    expect(root().attributes('data-matched')).toBe('false');
    expect(wrapper.get('input').classes()).toContain('ring-danger');
    await wrapper.get('input').setValue('PROD-EU');
    expect(root().attributes('data-matched')).toBe('false');
    await wrapper.get('input').setValue('prod-eu');
    expect(root().attributes('data-matched')).toBe('true');
    expect(wrapper.get('input').classes()).not.toContain('ring-danger');
    wrapper.unmount();
  });
});
