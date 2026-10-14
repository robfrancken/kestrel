import { describe, expect, it } from 'vitest';

import { sidebarRowHeight } from '../row-height';

// WP 3.6, CONS-15: list rows follow density and the UI font size.
describe('sidebarRowHeight', () => {
  it('is --suite-sidebar-row-height (8 spacing steps) at the default font size', () => {
    expect(sidebarRowHeight('compact', 13)).toBe(28);
    expect(sidebarRowHeight('comfortable', 13)).toBe(32);
  });

  it('grows and shrinks with the UI font size', () => {
    expect(sidebarRowHeight('compact', 16)).toBe(34);
    expect(sidebarRowHeight('comfortable', 16)).toBe(39);
    expect(sidebarRowHeight('compact', 11)).toBe(24);
  });
});
