import { afterEach, describe, expect, it } from 'vitest';

import type { TestApp } from '../../../shell/__tests__/harness';
import {
  byTestId,
  mountSettingsApp,
  openSettings,
  resetDocument,
  settle,
  typeInto,
  waitFor,
} from './helpers';

// Theming design §3 and §10 (Settings → General): theme cards grouped Light and Dark choose
// appearance.lightTheme and appearance.darkTheme; the system/light/dark control stays.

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

async function openGeneral(): Promise<TestApp> {
  const mounted = await mountSettingsApp();
  await openSettings(mounted, 'general');
  await waitFor('settings.themes.light');
  return mounted;
}

describe('theme cards', () => {
  // The five built-ins whose palettes arrive with design-language D5 stay hidden until then.
  it('show the eight ready built-ins in a Light and a Dark group', async () => {
    app = await openGeneral();
    expect(cardIds('light')).toEqual(['graphite-light', 'hc-light', 'solarized-light']);
    expect(cardIds('dark')).toEqual(['graphite', 'hc-dark', 'solarized-dark', 'nord', 'dracula']);
    const graphite = byTestId('settings.themes.card.graphite');
    expect(document.querySelector(`label[for="${graphite?.id}"]`)?.textContent).toContain('Graphite');
    expect(byTestId('settings.themes.light')?.dataset['settingKey']).toBe('appearance.lightTheme');
    expect(byTestId('settings.themes.dark')?.dataset['settingKey']).toBe('appearance.darkTheme');
    const nord = byTestId('settings.themes.card.nord');
    expect(document.querySelector(`label[for="${nord?.id}"]`)?.textContent).toContain('Nord');
    // The mode control stays in the General section.
    expect(byTestId('settings.setting.appearance.theme.control')).not.toBeNull();
  });

  it('mark the current picks, Graphite Light and Graphite by default, as checked', async () => {
    app = await openGeneral();
    expect(byTestId('settings.themes.card.graphite-light')?.getAttribute('aria-checked')).toBe('true');
    expect(byTestId('settings.themes.card.graphite')?.getAttribute('aria-checked')).toBe('true');
    expect(byTestId('settings.themes.card.nord')?.getAttribute('aria-checked')).toBe('false');
  });

  it('pick the dark theme, which applies at once in dark mode', async () => {
    app = await openGeneral();
    await typeInto(byTestId('settings.setting.appearance.theme.control'), 'dark');
    byTestId('settings.themes.card.nord')?.click();
    await settle();
    expect(app.shell.settings.settings['appearance.darkTheme']).toBe('nord');
    expect(document.documentElement.dataset['theme']).toBe('nord');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(byTestId('settings.themes.card.nord')?.getAttribute('aria-checked')).toBe('true');
  });

  it('pick the light theme without changing the dark one', async () => {
    app = await openGeneral();
    await typeInto(byTestId('settings.setting.appearance.theme.control'), 'light');
    byTestId('settings.themes.card.solarized-light')?.click();
    await settle();
    expect(app.shell.settings.settings['appearance.lightTheme']).toBe('solarized-light');
    expect(app.shell.settings.settings['appearance.darkTheme']).toBe('graphite');
    expect(document.documentElement.dataset['theme']).toBe('solarized-light');
  });

  it('move between cards with the arrow keys, as a radio group', async () => {
    app = await openGeneral();
    const first = byTestId('settings.themes.card.graphite');
    first?.focus();
    first?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await settle();
    expect(document.activeElement).toBe(byTestId('settings.themes.card.hc-dark'));
    expect(app.shell.settings.settings['appearance.darkTheme']).toBe('hc-dark');
  });

  it('show only when the search matches the theme setting', async () => {
    app = await openGeneral();
    await typeInto(byTestId('settings.search'), 'density', false);
    expect(byTestId('settings.setting.appearance.density')).not.toBeNull();
    expect(byTestId('settings.setting.appearance.uiFontSize')).toBeNull();
    expect(byTestId('settings.themes.light')).toBeNull();
    await typeInto(byTestId('settings.search'), 'theme', false);
    await waitFor('settings.themes.dark');
    expect(byTestId('settings.setting.appearance.density')).toBeNull();
  });
});
