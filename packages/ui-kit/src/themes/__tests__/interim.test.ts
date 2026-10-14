import { BUILTIN_THEME_IDS, EnvironmentTagSchema, type BuiltinThemeId } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES } from '../builtins';
import { dracula } from '../dracula';
import { hcDark } from '../hc-dark';
import { hcLight } from '../hc-light';
import {
  LEGACY_PALETTE_IDS,
  PENDING_THEME_IDS,
  READY_THEME_IDS,
  withInterimTokens,
  type LegacyTheme,
} from '../interim';
import { nord } from '../nord';
import { solarizedDark } from '../solarized-dark';
import { solarizedLight } from '../solarized-light';

// Design-language D1 (plan Task 4): until D5 authors every built-in on the ladder (D2 did the Graphite twins), the
// tokens D1 added are derived from each legacy palette's own, and the five new ids are copies of their kind's Graphite
// twin. Nothing looks different: no existing token changes.

const TAGS = EnvironmentTagSchema.options;

describe.each([
  ['a light theme', solarizedLight, '#0000001f'],
  ['a dark theme', nord, '#00000099'],
] as const)('withInterimTokens on %s', (_, legacy, shadow) => {
  const theme = withInterimTokens(legacy);
  const { tokens } = legacy;

  it('keeps every existing token, editor, grid and env value', () => {
    expect(theme).toMatchObject(legacy);
  });

  it("derives the UI tokens D1 added from the theme's own", () => {
    expect(theme.tokens).toMatchObject({
      'text-3': tokens['muted-foreground'],
      neutral: tokens['muted-foreground'],
      'line-faint': tokens.border,
      'accent-strong': tokens.foreground,
      'accent-soft': tokens.accent,
      'accent-ring': tokens.ring,
      'selection-bar': tokens.primary,
      'success-soft': tokens.muted,
      'warning-soft': tokens.muted,
      'danger-soft': tokens.muted,
      'neutral-soft': tokens.muted,
      danger: tokens.destructive,
      shadow,
    });
  });

  it.each(TAGS)('derives the %s cue tokens: a 10 %% wash, a 30 %% border, foreground text', (tag) => {
    expect(theme.env[`${tag}-soft`]).toBe(`${legacy.env[tag]}1a`);
    expect(theme.env[`${tag}-border`]).toBe(`${legacy.env[tag]}4d`);
    expect(theme.env[`${tag}-text`]).toBe(tokens.foreground);
  });
});

describe('withInterimTokens', () => {
  it("throws when an environment colour isn't #rrggbb", () => {
    const legacy: LegacyTheme = { ...nord, env: { ...nord.env, local: 'oklch(0.5 0 0)' } };
    expect(() => withInterimTokens(legacy)).toThrow(/env\.local/);
  });
});

const LEGACY = {
  'hc-light': hcLight,
  'hc-dark': hcDark,
  'solarized-light': solarizedLight,
  'solarized-dark': solarizedDark,
  nord,
  dracula,
} satisfies Partial<Record<BuiltinThemeId, LegacyTheme>>;

describe('the built-ins on interim values', () => {
  it("are the design language's thirteen: the Graphite twins, five pending and six legacy palettes", () => {
    expect(Object.keys(BUILTIN_THEMES)).toEqual([...BUILTIN_THEME_IDS]);
    expect([...PENDING_THEME_IDS]).toEqual(['indigo', 'daylight', 'glacier', 'plum', 'paper']);
    expect([...LEGACY_PALETTE_IDS]).toEqual(Object.keys(LEGACY));
    for (const id of BUILTIN_THEME_IDS) {
      const kinds = [id.startsWith('graphite'), PENDING_THEME_IDS.has(id), LEGACY_PALETTE_IDS.has(id)];
      expect(kinds.filter(Boolean), id).toHaveLength(1);
    }
    expect(READY_THEME_IDS).toEqual(['graphite', 'graphite-light', ...Object.keys(LEGACY)]);
  });

  it.each(Object.entries(LEGACY))('%s is withInterimTokens of its file', (id, legacy) => {
    expect(BUILTIN_THEMES[id as BuiltinThemeId]).toEqual(withInterimTokens(legacy));
  });

  it.each([
    ['indigo', 'Indigo night', 'graphite'],
    ['daylight', 'Daylight', 'graphite-light'],
    ['glacier', 'Glacier', 'graphite'],
    ['plum', 'Plum', 'graphite'],
    ['paper', 'Paper', 'graphite-light'],
  ] as const)('%s is a copy of its twin until D5 (%s, from %s)', (id, name, twin) => {
    expect(BUILTIN_THEMES[id]).toEqual({ ...BUILTIN_THEMES[twin], id, name });
  });

  it("keep the Graphite twins' names and ids", () => {
    expect(BUILTIN_THEMES.graphite).toMatchObject({ id: 'graphite', name: 'Graphite', kind: 'dark' });
    expect(BUILTIN_THEMES['graphite-light']).toMatchObject({
      id: 'graphite-light',
      name: 'Graphite Light',
      kind: 'light',
    });
  });
});
