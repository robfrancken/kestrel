import { defaultSettings, type ResolvedTheme, type Settings } from '@suite/contracts';
import { BUILTIN_THEMES, themeVariables } from '@suite/ui-kit/themes';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick, shallowRef } from 'vue';

import { accentFor, activeThemeId, applyTheme, builtinResolver, type ThemeResolver } from '../theme';

/** A controllable `(prefers-color-scheme: dark)`. */
function fakeColorScheme(dark: boolean): { set(dark: boolean): void } {
  const listeners = new Set<() => void>();
  const query = {
    matches: dark,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  };
  vi.spyOn(window, 'matchMedia').mockReturnValue(query as unknown as MediaQueryList);
  return {
    set(value) {
      query.matches = value;
      for (const listener of listeners) listener();
    },
  };
}

const settingsWith = (overrides: Partial<Settings> = {}) =>
  shallowRef<Settings>({ ...defaultSettings(), ...overrides });

const deps = (resolver: ThemeResolver = builtinResolver) => ({
  resolver,
  onMissing: vi.fn<(id: string, fallback: string) => void>(),
  setBackground: vi.fn<(hex: string) => void>(),
});

function expectTheme(root: HTMLElement, theme: ResolvedTheme): void {
  expect(root.dataset['theme']).toBe(theme.id);
  expect(root.classList.contains('dark')).toBe(theme.kind === 'dark');
  for (const [name, value] of themeVariables(theme))
    expect(root.style.getPropertyValue(name), name).toBe(value);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('activeThemeId', () => {
  const settings = {
    ...defaultSettings(),
    'appearance.lightTheme': 'solarized-light',
    'appearance.darkTheme': 'nord',
  } satisfies Settings;

  it('follows the OS in system mode', () => {
    expect(activeThemeId(settings, false)).toBe('solarized-light');
    expect(activeThemeId(settings, true)).toBe('nord');
  });

  it('uses the light pick in light mode and the dark pick in dark mode, whatever the OS', () => {
    expect(activeThemeId({ ...settings, 'appearance.theme': 'light' }, true)).toBe('solarized-light');
    expect(activeThemeId({ ...settings, 'appearance.theme': 'dark' }, false)).toBe('nord');
  });
});

describe('applyTheme', () => {
  it('applies density and font sizes, and follows changes', async () => {
    fakeColorScheme(false);
    const root = document.createElement('div');
    const settings = settingsWith({ 'appearance.theme': 'dark', 'appearance.uiFontSize': 14 });
    const stop = applyTheme(settings, deps(), root);
    expect(root.classList.contains('dark')).toBe(true);
    expect(root.dataset['density']).toBe('compact');
    expect(root.style.getPropertyValue('--suite-ui-font-size')).toBe('14px');
    settings.value = {
      ...settings.value,
      'appearance.theme': 'light',
      'appearance.density': 'comfortable',
      'grid.fontFamily': 'Iosevka',
    };
    await nextTick();
    expect(root.classList.contains('dark')).toBe(false);
    expect(root.dataset['density']).toBe('comfortable');
    expect(root.style.getPropertyValue('--suite-grid-font-family')).toBe('Iosevka');
    stop();
  });

  it('applies shape and reduced motion, and switches them live (design-language design §2.3, §2.4)', async () => {
    fakeColorScheme(false);
    const root = document.createElement('div');
    const settings = settingsWith();
    const stop = applyTheme(settings, deps(), root);
    expect(root.dataset['shape']).toBe('crisp');
    expect(root.hasAttribute('data-reduced-motion')).toBe(false);
    settings.value = { ...settings.value, 'appearance.shape': 'soft', 'appearance.reducedMotion': true };
    await nextTick();
    expect(root.dataset['shape']).toBe('soft');
    expect(root.hasAttribute('data-reduced-motion')).toBe(true);
    settings.value = { ...settings.value, 'appearance.shape': 'crisp', 'appearance.reducedMotion': false };
    await nextTick();
    expect(root.dataset['shape']).toBe('crisp');
    expect(root.hasAttribute('data-reduced-motion')).toBe(false);
    stop();
  });

  it('applies Graphite Light, or Graphite on a dark OS, by default (design-language design DL1)', () => {
    const scheme = fakeColorScheme(false);
    const root = document.createElement('div');
    const stop = applyTheme(settingsWith(), deps(), root);
    expectTheme(root, BUILTIN_THEMES['graphite-light']);
    scheme.set(true);
    expectTheme(root, BUILTIN_THEMES.graphite);
    stop();
  });

  it('rewrites every token on each switch', async () => {
    const scheme = fakeColorScheme(false);
    const root = document.createElement('div');
    const settings = settingsWith({
      'appearance.lightTheme': 'solarized-light',
      'appearance.darkTheme': 'nord',
    });
    const stop = applyTheme(settings, deps(), root);
    expectTheme(root, BUILTIN_THEMES['solarized-light']);
    scheme.set(true);
    expectTheme(root, BUILTIN_THEMES.nord);
    scheme.set(false);
    expectTheme(root, BUILTIN_THEMES['solarized-light']);
    settings.value = { ...settings.value, 'appearance.lightTheme': 'hc-light' };
    await nextTick();
    expectTheme(root, BUILTIN_THEMES['hc-light']);
    stop();
    scheme.set(true);
    expectTheme(root, BUILTIN_THEMES['hc-light']); // stopped: no longer follows the OS
  });

  it('uses the light pick in light mode even when the OS is dark', () => {
    fakeColorScheme(true);
    const root = document.createElement('div');
    const stop = applyTheme(
      settingsWith({ 'appearance.theme': 'light', 'appearance.lightTheme': 'solarized-light' }),
      deps(),
      root,
    );
    expectTheme(root, BUILTIN_THEMES['solarized-light']);
    stop();
  });

  it("falls back to the kind's default with one toast", async () => {
    fakeColorScheme(true);
    const root = document.createElement('div');
    const settings = settingsWith({ 'appearance.darkTheme': 'custom:gone' });
    const d = deps();
    const stop = applyTheme(settings, d, root);
    expectTheme(root, BUILTIN_THEMES.graphite);
    expect(d.onMissing).toHaveBeenCalledExactlyOnceWith('custom:gone', 'graphite');
    settings.value = { ...settings.value, 'appearance.density': 'comfortable' };
    await nextTick();
    expect(d.onMissing).toHaveBeenCalledOnce();
    stop();
  });

  it('keeps the current theme while a custom theme is pending, without a toast', async () => {
    fakeColorScheme(false);
    const root = document.createElement('div');
    const settings = settingsWith({ 'appearance.lightTheme': 'solarized-light' });
    const resolver: ThemeResolver = {
      resolve: (id) => (id.startsWith('custom:') ? 'pending' : builtinResolver.resolve(id)),
    };
    const d = deps(resolver);
    const stop = applyTheme(settings, d, root);
    settings.value = { ...settings.value, 'appearance.lightTheme': 'custom:loading' };
    await nextTick();
    expectTheme(root, BUILTIN_THEMES['solarized-light']);
    expect(d.onMissing).not.toHaveBeenCalled();
    stop();
  });

  it('sends the background to the window once per distinct colour', async () => {
    const scheme = fakeColorScheme(false);
    const root = document.createElement('div');
    const settings = settingsWith({ 'appearance.darkTheme': 'nord' });
    const d = deps();
    const stop = applyTheme(settings, d, root);
    settings.value = { ...settings.value, 'appearance.density': 'comfortable' };
    await nextTick();
    scheme.set(true);
    scheme.set(true);
    expect(d.setBackground.mock.calls).toEqual([['#f4f4f5'], ['#3b4252']]); // the frames
    stop();
  });
});

describe('accentFor', () => {
  it('uses the connection color, else its environment, for the accent', () => {
    expect(accentFor({ color: '#112233', environment: 'production' })).toBe('#112233');
    expect(accentFor({ color: null, environment: 'production' })).toBe('var(--env-production)');
    expect(accentFor(null)).toBeNull();
  });
});
