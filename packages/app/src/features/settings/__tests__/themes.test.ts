import { BUILTIN_THEMES, SHAPE_RADII } from '@suite/ui-kit/themes';
import { afterEach, describe, expect, it } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import {
  byTestId,
  mountSettingsApp,
  openSettings,
  resetDocument,
  settle,
  typeInto,
  waitFor,
} from './helpers';

// Theming design §3 and §10 (Settings → Appearance): theme cards grouped Light and Dark choose
// appearance.lightTheme and appearance.darkTheme; the system/light/dark control stays. Design-language D5 (DL3, DL4):
// all thirteen built-ins, each card drawn from its own theme in the current shape, and a Crisp and a Soft card above
// them that pick appearance.shape.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  resetDocument();
});

const cardIds = (group: string): string[] =>
  [
    ...(byTestId(`settings.themes.${group}`)?.querySelectorAll<HTMLElement>(
      '[data-testid^="settings.themes.card."]',
    ) ?? []),
  ].map((card) => card.dataset['testid']?.slice('settings.themes.card.'.length) ?? '');

async function openAppearance(): Promise<TestApp> {
  const mounted = await mountSettingsApp();
  await openSettings(mounted, 'appearance');
  await waitFor('settings.themes.light');
  return mounted;
}

/** The drawing's custom properties (`--sw-*`) inside `root`, by name. */
const drawing = (root: Element | null | undefined): Record<string, string> => {
  const style = root?.querySelector<HTMLElement>('[data-swatch]')?.style;
  if (!style) return {};
  const names = Array.from({ length: style.length }, (_, i) => style.item(i));
  return Object.fromEntries(
    names.filter((name) => name.startsWith('--sw-')).map((name) => [name, style.getPropertyValue(name)]),
  );
};

/** Whether the element with test id `first` comes before the one with `second`. */
const precedes = (first: string, second: string): boolean => {
  const [a, b] = [byTestId(first), byTestId(second)];
  return a !== null && b !== null && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
};

const cardOf = (id: string): Element | null | undefined =>
  byTestId(`settings.themes.card.${id}`)?.closest('[data-theme-card]');

describe('theme cards', () => {
  it('show the thirteen built-ins in a Light and a Dark group, in DL3 order', async () => {
    app = await openAppearance();
    expect(cardIds('light')).toEqual(['graphite-light', 'daylight', 'paper', 'hc-light', 'solarized-light']);
    expect(cardIds('dark')).toEqual([
      'graphite',
      'indigo',
      'glacier',
      'plum',
      'hc-dark',
      'solarized-dark',
      'nord',
      'dracula',
    ]);
    const graphite = byTestId('settings.themes.card.graphite');
    expect(document.querySelector(`label[for="${graphite?.id}"]`)?.textContent).toContain('Graphite');
    expect(byTestId('settings.themes.light')?.dataset['settingKey']).toBe('appearance.lightTheme');
    expect(byTestId('settings.themes.dark')?.dataset['settingKey']).toBe('appearance.darkTheme');
    const nord = byTestId('settings.themes.card.nord');
    expect(document.querySelector(`label[for="${nord?.id}"]`)?.textContent).toContain('Nord');
    // The mode control stays in the Appearance section, as a segmented control (Settings v2), and its groups are cards.
    expect(byTestId('settings.setting.appearance.theme.control')?.getAttribute('role')).toBe('radiogroup');
    expect(byTestId('settings.section.appearance.group.appearance.theme')?.dataset['slot']).toBe('card');
  });

  it('mark the current picks, Graphite Light and Graphite by default, as checked', async () => {
    app = await openAppearance();
    expect(byTestId('settings.themes.card.graphite-light')?.getAttribute('aria-checked')).toBe('true');
    expect(byTestId('settings.themes.card.graphite')?.getAttribute('aria-checked')).toBe('true');
    expect(byTestId('settings.themes.card.nord')?.getAttribute('aria-checked')).toBe('false');
  });

  // A long name ("High contrast light") wraps beside its radio, never leaving the radio alone on a line, and each
  // row of cards shares one height (maintainer, 2026-11-14). jsdom has no layout: this checks the structure for it.
  it('keep each radio on its name’s line, in rows of equal height', async () => {
    app = await openAppearance();
    const line = byTestId('settings.themes.card.hc-light')?.parentElement;
    expect(line?.dataset['slot']).toBe('swatch-card-name');
    expect(line?.classList.contains('flex-wrap')).toBe(false);
    expect(line?.textContent?.trim()).toBe('High contrast light');
    const grid = byTestId('settings.themes.light')?.querySelector('[role="radiogroup"]');
    expect(grid?.classList.contains('auto-rows-fr')).toBe(true);
  });

  it('pick the dark theme, which applies at once in dark mode', async () => {
    app = await openAppearance();
    byTestId('settings.setting.appearance.theme.control.dark')?.click();
    await settle();
    byTestId('settings.themes.card.nord')?.click();
    await settle();
    expect(app.shell.settings.settings['appearance.darkTheme']).toBe('nord');
    expect(document.documentElement.dataset['theme']).toBe('nord');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(byTestId('settings.themes.card.nord')?.getAttribute('aria-checked')).toBe('true');
  });

  it('pick the light theme without changing the dark one', async () => {
    app = await openAppearance();
    byTestId('settings.setting.appearance.theme.control.light')?.click();
    await settle();
    byTestId('settings.themes.card.solarized-light')?.click();
    await settle();
    expect(app.shell.settings.settings['appearance.lightTheme']).toBe('solarized-light');
    expect(app.shell.settings.settings['appearance.darkTheme']).toBe('graphite');
    expect(document.documentElement.dataset['theme']).toBe('solarized-light');
  });

  it('move between cards with the arrow keys, as a radio group', async () => {
    app = await openAppearance();
    const first = byTestId('settings.themes.card.graphite');
    first?.focus();
    first?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await settle();
    expect(document.activeElement).toBe(byTestId('settings.themes.card.indigo'));
    expect(app.shell.settings.settings['appearance.darkTheme']).toBe('indigo');
  });

  it("draw each card's mini window from that theme's values only", async () => {
    app = await openAppearance();
    for (const id of ['nord', 'paper', 'hc-dark'] as const) {
      const { tokens, editor, env } = BUILTIN_THEMES[id];
      expect(drawing(cardOf(id)), id).toEqual({
        '--sw-frame': tokens.sidebar,
        '--sw-panel': tokens.background,
        '--sw-line': tokens.border,
        '--sw-text': tokens.foreground,
        '--sw-text-2': tokens['muted-foreground'],
        '--sw-text-3': tokens['text-3'],
        '--sw-accent-soft': tokens['accent-soft'],
        '--sw-accent-ring': tokens['accent-ring'],
        '--sw-selection-bar': tokens['selection-bar'],
        '--sw-primary': tokens.primary,
        '--sw-keyword': editor.keyword,
        '--sw-string': editor.string,
        '--sw-function': editor.function,
        '--sw-production': env.production,
      });
    }
  });

  it('show only when the search matches the theme setting', async () => {
    app = await openAppearance();
    await typeInto(byTestId('settings.search'), 'density', false);
    expect(byTestId('settings.setting.appearance.density')).not.toBeNull();
    expect(byTestId('settings.setting.appearance.uiFontSize')).toBeNull();
    expect(byTestId('settings.themes.light')).toBeNull();
    await typeInto(byTestId('settings.search'), 'theme', false);
    await waitFor('settings.themes.dark');
    expect(byTestId('settings.setting.appearance.density')).toBeNull();
  });
});

describe('shape cards', () => {
  it('lead Layout, after the theme setting and its cards (UI-13), and pick Crisp by default', async () => {
    app = await openAppearance();
    const group = byTestId('settings.shape');
    expect(group?.dataset['settingKey']).toBe('appearance.shape');
    expect(group?.querySelector('[role="radiogroup"]')?.getAttribute('aria-labelledby')).toBeTruthy();
    expect(group?.textContent).toContain('Corners');
    // The select row is gone: the cards are the control.
    expect(byTestId('settings.setting.appearance.shape')).toBeNull();
    expect(precedes('settings.setting.appearance.theme', 'settings.themes.light')).toBe(true);
    expect(precedes('settings.themes.dark', 'settings.section.appearance.heading.appearance.shape')).toBe(
      true,
    );
    expect(precedes('settings.section.appearance.heading.appearance.shape', 'settings.shape')).toBe(true);
    expect(byTestId('settings.shape.crisp')?.getAttribute('aria-checked')).toBe('true');
    expect(byTestId('settings.shape.soft')?.getAttribute('aria-checked')).toBe('false');
    expect(
      document.querySelector(`label[for="${byTestId('settings.shape.soft')?.id}"]`)?.textContent,
    ).toContain('Soft');
  });

  it("draw the current theme in their own shape's radii, whatever the current shape", async () => {
    app = await openAppearance();
    for (const shape of ['crisp', 'soft'] as const) {
      const card = byTestId(`settings.shape.${shape}`)?.closest<HTMLElement>('[data-shape-card]');
      const radii = SHAPE_RADII[shape];
      expect(card?.style.getPropertyValue('--suite-radius-card'), shape).toBe(radii.card);
      expect(card?.style.getPropertyValue('--suite-radius-panel'), shape).toBe(radii.panel);
      // The current theme's own custom properties, so the drawing follows a theme switch.
      expect(drawing(card)['--sw-frame']).toBe('var(--sidebar)');
      expect(drawing(card)['--sw-keyword']).toBe('var(--editor-keyword)');
      expect(drawing(card)['--sw-production']).toBe('var(--env-production)');
    }
  });

  it('pick Soft, which applies at once, and move back with the arrow keys', async () => {
    app = await openAppearance();
    byTestId('settings.shape.soft')?.click();
    await settle();
    expect(app.shell.settings.settings['appearance.shape']).toBe('soft');
    expect(document.documentElement.dataset['shape']).toBe('soft');
    expect(byTestId('settings.shape.soft')?.getAttribute('aria-checked')).toBe('true');
    // Theme cards carry no radius of their own: they follow the shape on <html>.
    expect(cardOf('nord')?.getAttribute('style') ?? '').not.toContain('--suite-radius');

    const soft = byTestId('settings.shape.soft');
    soft?.focus();
    soft?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    await settle();
    expect(document.activeElement).toBe(byTestId('settings.shape.crisp'));
    expect(app.shell.settings.settings['appearance.shape']).toBe('crisp');
    expect(document.documentElement.dataset['shape']).toBe('crisp');
  });

  it('show alone when the search matches only the shape setting', async () => {
    app = await openAppearance();
    await typeInto(byTestId('settings.search'), 'shape', false);
    await waitFor('settings.shape');
    expect(byTestId('settings.themes.light')).toBeNull();
    expect(byTestId('settings.setting.appearance.theme')).toBeNull();
  });
});
