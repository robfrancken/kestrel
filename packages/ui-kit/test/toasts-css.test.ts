// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { stylesCss } from './css';

// UI-33, board PatToasts v2: toasts are pills on the primary fill, their icon in a square of the kind's tone.

const rule = (selector: string): string => {
  const start = stylesCss.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`No "${selector}" rule`);
  return stylesCss.slice(start, stylesCss.indexOf('}', start));
};

describe('toasts', () => {
  it('sit on the primary fill, with a 12px radius', () => {
    const toast = rule("[data-sonner-toaster] [data-sonner-toast][data-styled='true']");
    expect(toast).toContain('background: var(--primary);');
    expect(toast).toContain('color: var(--primary-foreground);');
    expect(toast).toContain('border-radius: 12px;');
  });

  it.each([
    ['success', '--success'],
    ['info', '--info'],
    ['warning', '--warning'],
    ['error', '--danger'],
  ])('give a %s toast its icon square in %s', (type, token) => {
    expect(rule(`[data-sonner-toaster] [data-sonner-toast][data-type='${type}'] [data-icon]`)).toContain(
      `background: var(${token});`,
    );
  });
});
