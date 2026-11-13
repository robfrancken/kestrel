import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import { CommonSegmented } from '.';

// Settings v2: a choice of two or three as a segmented control, a radio group under the hood.

const OPTIONS = [
  { value: 'system', label: 'Match computer' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

describe('CommonSegmented', () => {
  it('is a radio group with one option checked, named by the consumer', () => {
    const control = mount(CommonSegmented, {
      props: { modelValue: 'light', options: OPTIONS },
      attrs: { 'aria-label': 'Light or dark', 'data-testid': 'theme' },
    });
    expect(control.attributes('role')).toBe('radiogroup');
    expect(control.attributes('aria-label')).toBe('Light or dark');
    const radios = control.findAll('[role="radio"]');
    expect(radios.map((radio) => radio.text())).toEqual(['Match computer', 'Light', 'Dark']);
    expect(control.get('[data-testid="theme.light"]').attributes('aria-checked')).toBe('true');
    expect(control.get('[data-testid="theme.dark"]').attributes('aria-checked')).toBe('false');
  });

  it('reports the option chosen', async () => {
    const control = mount(CommonSegmented, {
      props: { modelValue: 'light', options: OPTIONS },
      attrs: { 'data-testid': 'theme' },
    });
    await control.get('[data-testid="theme.dark"]').trigger('click');
    expect(control.emitted('update:modelValue')?.at(-1)).toEqual(['dark']);
  });
});
