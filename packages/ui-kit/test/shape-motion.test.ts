// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { block, declarations, stylesCss } from './css';

// Design-language design §2.3 (shape), §2.4 (depth, motion, density) and §7 item 5: CSS custom properties driven by
// settings (data-shape, data-reduced-motion, data-density on <html>), never theme tokens.

const root = declarations(':root');
const soft = declarations(":root[data-shape='soft']");
const comfortable = declarations(":root[data-density='comfortable']");
const theme = declarations('@theme inline');

describe('shape', () => {
  it.each([
    ['control', '5px', '10px'],
    ['item', '6px', '12px'],
    ['card', '7px', '16px'],
    ['panel', '8px', '18px'],
  ])('the %s radius is %s crisp and %s soft', (step, crisp, round) => {
    expect(root.get(`--suite-radius-${step}`)).toBe(crisp);
    expect(soft.get(`--suite-radius-${step}`)).toBe(round);
  });

  it("maps Tailwind's radii onto the steps, and --radius (Sonner's toasts) onto cards", () => {
    expect(theme.get('--radius-sm')).toBe('var(--suite-radius-item)');
    expect(theme.get('--radius-md')).toBe('var(--suite-radius-control)');
    expect(theme.get('--radius-lg')).toBe('var(--suite-radius-panel)');
    expect(theme.get('--radius-xl')).toBe('var(--suite-radius-card)');
    expect(root.get('--radius')).toBe('var(--suite-radius-card)');
  });
});

describe('depth', () => {
  it('gives overlays one shadow in the theme’s shadow colour', () => {
    expect(root.get('--suite-shadow-overlay')).toBe('0 24px 64px -16px var(--shadow)');
    for (const size of ['md', 'lg', 'xl', '2xl'])
      expect(theme.get(`--shadow-${size}`)).toBe('var(--suite-shadow-overlay)');
  });

  it("gives toasts the overlay shadow instead of vue-sonner's own, keeping its focus ring", () => {
    expect(stylesCss).toMatch(
      /\[data-sonner-toast\]\[data-styled='true'\]:not\(:focus-visible\)\s*\{\s*box-shadow: var\(--suite-shadow-overlay\);\s*\}/,
    );
  });

  it('draws no decorative shadow on surfaces', () => {
    for (const size of ['2xs', 'xs', 'sm']) expect(theme.get(`--shadow-${size}`)).toBe('0 0 #0000');
  });
});

describe('motion', () => {
  it('has three durations and one ease-out curve', () => {
    expect(root.get('--suite-motion-fast')).toBe('120ms');
    expect(root.get('--suite-motion-medium')).toBe('160ms');
    expect(root.get('--suite-motion-slow')).toBe('180ms');
    expect(root.get('--suite-ease-out')).toBe('cubic-bezier(0, 0, 0.2, 1)');
    expect(theme.get('--default-transition-duration')).toBe('var(--suite-motion-fast)');
    expect(theme.get('--default-transition-timing-function')).toBe('var(--suite-ease-out)');
  });

  it('fades menus, popovers and tooltips in fast, and dialogs and sheets in slow with a slight scale', () => {
    /** The rule naming the slot's open states (`open`; tooltips: `delayed-open`, `instant-open`). */
    const rule = (slot: string): string => {
      const at = stylesCss.indexOf(`[data-slot='${slot}'][data-state$='open']`);
      return at === -1 ? '' : stylesCss.slice(stylesCss.indexOf('{', at) + 1, stylesCss.indexOf('}', at));
    };
    for (const slot of [
      'dropdown-menu-content',
      'dropdown-menu-sub-content',
      'context-menu-content',
      'context-menu-sub-content',
      'menubar-content',
      'menubar-sub-content',
      'popover-content',
      'hover-card-content',
      'select-content',
      'tooltip-content',
    ])
      expect(rule(slot), slot).toMatch(
        /animation: suite-fade-in var\(--suite-motion-fast\) var\(--suite-ease-out\)/,
      );
    // Drawers keep vaul's own slide.
    for (const slot of ['dialog-content', 'alert-dialog-content', 'sheet-content'])
      expect(rule(slot), slot).toMatch(
        /animation: suite-pop-in var\(--suite-motion-slow\) var\(--suite-ease-out\)/,
      );
    for (const slot of ['dialog-overlay', 'alert-dialog-overlay', 'sheet-overlay'])
      expect(rule(slot), slot).toMatch(
        /animation: suite-fade-in var\(--suite-motion-slow\) var\(--suite-ease-out\)/,
      );
    expect(stylesCss).toMatch(/@keyframes suite-fade-in\s*\{\s*from\s*\{\s*opacity: 0;\s*\}\s*\}/);
    // `scale` composes with the dialogs' centring translate, unlike `transform`.
    expect(stylesCss).toMatch(
      /@keyframes suite-pop-in\s*\{\s*from\s*\{\s*opacity: 0;\s*scale: 0\.98;\s*\}\s*\}/,
    );
  });

  it("stops every skeleton's pulse, the ones inside shadcn's parts included (§7 item 5)", () => {
    expect(stylesCss).toMatch(/\[data-slot='skeleton'\]\.animate-pulse\s*\{\s*animation: none;\s*\}/);
  });

  it('removes all motion under prefers-reduced-motion and under the app setting alike', () => {
    const base = block('@layer base');
    const media = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n {2}\}/.exec(base)?.[1] ?? '';
    const setting = /:root\[data-reduced-motion\] \*,[\s\S]*?\{([^}]*)\}/.exec(base)?.[1] ?? '';
    for (const body of [media, setting]) {
      expect(body).toContain('animation-duration: 0.01ms !important;');
      expect(body).toContain('animation-iteration-count: 1 !important;');
      expect(body).toContain('transition-duration: 0.01ms !important;');
    }
  });
});

describe('density', () => {
  it('derives every row from the spacing step', () => {
    expect(root.get('--suite-row-height')).toBe('round(down, calc(var(--spacing) * 9), 1px)');
    expect(root.get('--suite-sidebar-row-height')).toBe('calc(var(--spacing) * 8)');
    expect(root.get('--suite-grid-row-height')).toBe('var(--suite-row-height)');
    expect(comfortable.get('--spacing')).toBe('0.25rem');
    expect([...comfortable.keys()]).toEqual(['--spacing']);
  });
});
