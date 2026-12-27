import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import { CommonInput } from '.';

// The UI polish pass (2026-12-24): `size="form"` is the boards' field for a real form (NebAdd, SetServerForm); the
// compact default stays for toolbars, filters and grids.

describe('CommonInput', () => {
  it('draws the form field at size="form", and never passes size on to the input', () => {
    const input = mount(CommonInput, { props: { size: 'form' } }).get('input');
    expect(input.classes()).toEqual(
      expect.arrayContaining(['rounded-[9px]', 'bg-background', 'dark:bg-card', 'border-line-strong']),
    );
    expect(input.classes()).not.toContain('h-8');
    expect(input.attributes('size')).toBeUndefined();
  });

  it('keeps the compact field by default', () => {
    const input = mount(CommonInput).get('input');
    expect(input.classes()).toEqual(expect.arrayContaining(['h-8', 'bg-surface-1']));
    expect(input.classes()).not.toContain('rounded-[9px]');
  });
});
