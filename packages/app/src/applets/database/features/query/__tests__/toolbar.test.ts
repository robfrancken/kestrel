import { afterEach, describe, expect, it } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { mountQuery, newTab, waitFor } from './helpers';

// D4: the query toolbar has exactly one primary (`default`-variant) action, Run, with its shortcut as a keycap.
// The default variant is the only one whose classes include `bg-primary`.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const isPrimary = (el: Element): boolean => el.classList.contains('bg-primary');

describe('query toolbar', () => {
  it('has Run as its only default-variant button', async () => {
    app = await mountQuery();
    await newTab(app);
    const toolbar = await waitFor('query.toolbar');
    const buttons = [...toolbar.querySelectorAll('button')];
    const primary = buttons.filter(isPrimary);
    expect(primary.map((b) => b.getAttribute('data-testid'))).toEqual(['query.toolbar.run']);
    expect(buttons.length).toBeGreaterThan(1);
  });

  it('uses outline buttons for the labelled actions and a 44 px hairline row', async () => {
    app = await mountQuery();
    await newTab(app);
    const toolbar = await waitFor('query.toolbar');
    for (const id of ['explain', 'format', 'save']) {
      const button = toolbar.querySelector(`[data-testid="query.toolbar.${id}"]`);
      expect(button?.getAttribute('data-variant'), id).toBe('outline');
      expect(button?.textContent?.trim().length, id).toBeGreaterThan(0);
    }
    expect(toolbar.className).toContain('min-h-11');
    expect(toolbar.className).toContain('border-line');
  });
});
