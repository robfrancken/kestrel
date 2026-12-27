import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import { CommonTextarea } from '.';

// The UI polish pass (2026-12-24): `size="form"` matches CommonInput's form field beside it, with room for a few
// lines; the compact default stays elsewhere.

describe('CommonTextarea', () => {
  it('draws the form field at size="form", and never passes size on to the textarea', () => {
    const textarea = mount(CommonTextarea, { props: { size: 'form' } }).get('textarea');
    expect(textarea.classes()).toEqual(
      expect.arrayContaining([
        'rounded-[9px]',
        'bg-background',
        'dark:bg-card',
        'border-line-strong',
        'min-h-[calc(var(--suite-ui-font-size)*88/14)]',
      ]),
    );
    expect(textarea.classes()).not.toContain('min-h-16');
    expect(textarea.attributes('size')).toBeUndefined();
  });

  it('keeps the compact field by default', () => {
    const textarea = mount(CommonTextarea).get('textarea');
    expect(textarea.classes()).toEqual(expect.arrayContaining(['min-h-16', 'bg-surface-1']));
    expect(textarea.classes()).not.toContain('rounded-[9px]');
  });
});
