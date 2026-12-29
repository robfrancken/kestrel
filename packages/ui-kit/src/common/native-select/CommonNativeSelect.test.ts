import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h } from 'vue';

import { CommonNativeSelect, CommonNativeSelectOption } from '.';

// The UI polish pass (2026-12-24): a width class sizes the field, not only the <select> inside shadcn's w-fit
// wrapper, and an option cut off by that width shows in full as the select's tooltip.

afterEach(() => {
  vi.restoreAllMocks();
});

const options = () => [
  h(CommonNativeSelectOption, { value: 'store' }, () => 'Store secrets in your system’s secret storage'),
  h(CommonNativeSelectOption, { value: 'ask' }, () => 'Ask every time'),
];

const select = (props: Record<string, unknown> = {}, attrs: Record<string, unknown> = {}) =>
  mount(CommonNativeSelect, {
    props: { modelValue: 'store', ...props },
    attrs: { 'data-testid': 'probe', ...attrs },
    slots: { default: options },
    attachTo: document.body,
  });

/** Lays the select out `room` px wide, with text `textWidth` px wide. */
function layOut(room: number, textWidth: number): void {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(room);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    font: '',
    measureText: () => ({ width: textWidth }),
  } as unknown as CanvasRenderingContext2D);
}

describe('CommonNativeSelect', () => {
  it('sizes the field with width classes, and keeps the others on the select', () => {
    const wrapper = select({ class: 'w-full max-w-80 flex-1 font-mono' });
    const field = wrapper.get('[data-slot="native-select-field"]');
    expect(field.classes()).toEqual(expect.arrayContaining(['w-full', 'max-w-80', 'flex-1']));
    const control = wrapper.get('select');
    expect(control.classes()).toContain('font-mono');
    expect(control.classes()).not.toContain('max-w-80');
    expect(control.attributes('data-testid')).toBe('probe');
    wrapper.unmount();
  });

  it('is as wide as its option without a width class', () => {
    const wrapper = select();
    expect(wrapper.get('[data-slot="native-select-field"]').classes()).toContain('w-fit');
    wrapper.unmount();
  });

  it('shows a cut-off option in full as its tooltip, and nothing when it fits', async () => {
    layOut(120, 300);
    const cut = select({ class: 'w-32' });
    await cut.get('[data-slot="native-select-field"]').trigger('pointerenter');
    expect(cut.get('select').attributes('title')).toBe('Store secrets in your system’s secret storage');
    cut.unmount();

    vi.restoreAllMocks();
    layOut(400, 300);
    const fits = select();
    await fits.get('[data-slot="native-select-field"]').trigger('pointerenter');
    expect(fits.get('select').attributes('title')).toBeUndefined();
    fits.unmount();
  });

  it("keeps the consumer's own title", async () => {
    layOut(120, 300);
    const wrapper = select({}, { title: 'Where passwords go' });
    await wrapper.get('[data-slot="native-select-field"]').trigger('pointerenter');
    expect(wrapper.get('select').attributes('title')).toBe('Where passwords go');
    wrapper.unmount();
  });

  it('draws the form field at size="form", and never passes size on to the select', () => {
    const wrapper = select({ size: 'form' });
    const control = wrapper.get('select');
    expect(control.classes()).toEqual(
      expect.arrayContaining(['rounded-[9px]', 'bg-background', 'dark:bg-card']),
    );
    expect(control.classes()).not.toContain('h-8');
    expect(control.classes()).toContain('pr-9');
    expect(control.attributes('size')).toBeUndefined();
    wrapper.unmount();
  });
});
