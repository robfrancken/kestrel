import { BUILTIN_THEME_IDS, THEME_LADDER, type UiToken } from '@suite/contracts';
import { BUILTIN_THEMES, contrastRatio, over, parseColor, type Rgba } from '@suite/ui-kit/themes';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { byTestId, mountTestApp, settle, type TestApp } from './harness';

// UI hunt 3, #14: in the light themes the current applet's row in the sidebar was marked by a fill at 1.03–1.10:1
// against the sidebar (the dark themes' 1.18–1.45:1), so only slightly heavier words said where you were. Whatever
// marks the row must stand out from the sidebar at 3:1 (WCAG 1.4.11), in every built-in theme.

let app: TestApp | null = null;
let current: Element | null = null;
beforeAll(async () => {
  app = await mountTestApp();
  app.shell.workspace.home = false;
  await settle();
  current = byTestId('shell.switcher.database');
});
afterAll(() => {
  app?.unmount();
  app = null;
});

/** The ladder's rungs by the theme token each lives on (`surface-3` is `accent`). */
const LADDER: Readonly<Record<string, UiToken>> = THEME_LADDER;

/**
 * The theme tokens that paint the backgrounds in the current row: each element's plain `bg-*` class (not hover: or
 * dark:), as the ladder rung or token it names.
 */
function marks(row: Element): UiToken[] {
  return [row, ...row.querySelectorAll('*')].flatMap((element) =>
    [...element.classList].flatMap((name): UiToken[] => {
      const rung = /^bg-([a-z0-9-]+)$/.exec(name)?.[1];
      if (!rung) return [];
      return [LADDER[rung] ?? (rung as UiToken)];
    }),
  );
}

describe('the current applet in the sidebar', () => {
  it('is the database row, marked as the current page', () => {
    expect(current?.getAttribute('aria-current')).toBe('page');
    expect(marks(current!).length).toBeGreaterThan(0);
  });

  it.each(BUILTIN_THEME_IDS)('has a mark that stands out from the sidebar at 3:1 in %s', (id) => {
    const tokens = BUILTIN_THEMES[id].tokens;
    const color = (token: UiToken): Rgba => parseColor(tokens[token])!;
    const sidebar = color('sidebar');
    const best = Math.max(
      ...marks(current!).map((token) => contrastRatio(over(color(token), sidebar), sidebar)),
    );
    expect(best).toBeGreaterThanOrEqual(3);
  });
});
