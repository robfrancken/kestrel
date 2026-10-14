import {
  EnvironmentTagSchema,
  THEME_GROUPS,
  THEME_LADDER,
  type LadderRung,
  type ThemeGroup,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES } from '../builtins';
import { ladderTheme, type LadderInput } from '../ladder';

// Design-language design §2.2: every theme is written on the ladder, and ladderTheme() fills shadcn's tokens from the
// rungs they alias (THEME_LADDER), so the two can't drift. Every input value is a distinct colour, so each assertion
// proves where a token comes from.

let next = 0;
const unique = (): string => `#${(++next).toString(16).padStart(6, '0')}`;
const RUNGS = Object.keys(THEME_LADDER) as LadderRung[];
const TAGS = EnvironmentTagSchema.options;
const tone = () => ({ text: unique(), soft: unique() });

const input: LadderInput = {
  id: 'graphite',
  name: 'Probe',
  kind: 'dark',
  ladder: Object.fromEntries(RUNGS.map((rung) => [rung, unique()])) as LadderInput['ladder'],
  status: { success: tone(), warning: tone(), neutral: tone(), danger: tone() },
  syntax: { keyword: unique(), string: unique(), number: unique(), function: unique() },
  grid: {
    'row-alt': unique(),
    'row-hover': unique(),
    dirty: unique(),
    inserted: unique(),
    deleted: unique(),
  },
  shadow: unique(),
  env: Object.fromEntries(
    TAGS.map((tag) => [
      tag,
      { color: unique(), foreground: unique(), soft: unique(), border: unique(), text: unique() },
    ]),
  ) as LadderInput['env'],
};
const theme = ladderTheme(input);
const { ladder, status, syntax } = input;

describe('ladderTheme', () => {
  it('keeps the id, name and kind', () => {
    expect(theme).toMatchObject({ id: 'graphite', name: 'Probe', kind: 'dark' });
  });

  it.each(RUNGS)('puts the %s rung on its THEME_LADDER token', (rung) => {
    expect(theme.tokens[THEME_LADDER[rung]]).toBe(ladder[rung]);
  });

  it('sets every token of every group, and nothing else', () => {
    for (const group of Object.keys(THEME_GROUPS) as ThemeGroup[]) {
      const values = theme[group] as Record<string, string>;
      expect(Object.keys(values).sort(), group).toEqual([...THEME_GROUPS[group].keys].sort());
      for (const key of THEME_GROUPS[group].keys) expect(values[key], `${group}.${key}`).toMatch(/^#/);
    }
  });

  it('derives the surfaces and their text from the rungs', () => {
    expect(theme.tokens).toMatchObject({
      card: ladder['surface-1'],
      popover: ladder['surface-1'],
      secondary: ladder['surface-3'],
      muted: ladder['surface-3'],
      'sidebar-accent': ladder['surface-3'],
      'card-foreground': ladder.text,
      'popover-foreground': ladder.text,
      'secondary-foreground': ladder.text,
      'accent-foreground': ladder.text,
      'sidebar-foreground': ladder.text,
      'sidebar-accent-foreground': ladder.text,
      'sidebar-border': ladder.line,
      'sidebar-primary': ladder.primary,
      'sidebar-primary-foreground': ladder['primary-foreground'],
    });
  });

  it('draws the focus ring in text-3 unless the input gives one', () => {
    expect(theme.tokens.ring).toBe(ladder['text-3']);
    expect(theme.tokens['sidebar-ring']).toBe(ladder['text-3']);
    const ring = unique();
    expect(ladderTheme({ ...input, ring }).tokens).toMatchObject({ ring, 'sidebar-ring': ring });
  });

  it('takes the status tones, the destructive colour and the charts from status and syntax', () => {
    expect(theme.tokens).toMatchObject({
      success: status.success.text,
      'success-soft': status.success.soft,
      warning: status.warning.text,
      'warning-soft': status.warning.soft,
      neutral: status.neutral.text,
      'neutral-soft': status.neutral.soft,
      danger: status.danger.text,
      'danger-soft': status.danger.soft,
      destructive: status.danger.text,
      'chart-1': syntax.function,
      'chart-2': syntax.string,
      'chart-3': syntax.number,
      'chart-4': syntax.keyword,
      'chart-5': status.danger.text,
      shadow: input.shadow,
    });
  });

  it('builds the editor from syntax and the ladder', () => {
    expect(theme.editor).toEqual({
      ...syntax,
      comment: ladder['text-3'],
      operator: ladder['text-2'],
      'current-statement': ladder['surface-3'],
      error: status.danger.text,
    });
  });

  it('builds the grid from the ladder and its extras', () => {
    expect(theme.grid).toEqual({
      header: ladder['surface-2'],
      gridline: ladder['line-faint'],
      selection: ladder['accent-soft'],
      'selection-border': ladder['selection-bar'],
      'active-cell': ladder.accent,
      null: ladder['text-2'],
      ...input.grid,
    });
  });

  it.each(TAGS)('gives the %s environment its five cue tokens', (tag) => {
    const cue = input.env[tag];
    expect(theme.env).toMatchObject({
      [tag]: cue.color,
      [`${tag}-foreground`]: cue.foreground,
      [`${tag}-soft`]: cue.soft,
      [`${tag}-border`]: cue.border,
      [`${tag}-text`]: cue.text,
    });
  });
});

// The spec's table (§2.2), rgba() written as #rrggbbaa: the Graphite twins are the canvas's values exactly.
describe.each([
  [
    'graphite',
    {
      frame: '#0b0b0c',
      'surface-1': '#111113',
      'surface-2': '#151517',
      'surface-3': '#1e1e21',
      line: '#ffffff14',
      'line-strong': '#ffffff1f',
      'line-faint': '#ffffff0b',
      text: '#ededee',
      'text-2': '#a3a3a8',
      'text-3': '#8b8b91',
      accent: '#f4f4f5',
      'accent-soft': '#ffffff14',
      'accent-ring': '#ffffff2e',
      primary: '#f4f4f5',
      'primary-foreground': '#0b0b0c',
      'selection-bar': '#f4f4f5',
    },
    '#ff5a6a',
  ],
  [
    'graphite-light',
    {
      frame: '#f4f4f5',
      'surface-1': '#fafafa',
      'surface-2': '#ffffff',
      'surface-3': '#efeff1',
      line: '#0a0a0c14',
      'line-strong': '#0a0a0c21',
      'line-faint': '#0a0a0c0d',
      text: '#111113',
      'text-2': '#52525b',
      'text-3': '#6b6b73',
      accent: '#111113',
      'accent-soft': '#0a0a0c0f',
      'accent-ring': '#0a0a0c29',
      primary: '#111113',
      'primary-foreground': '#ffffff',
      'selection-bar': '#111113',
    },
    '#dc2626',
  ],
] as const)('the %s palette', (id, rungs, production) => {
  const builtin = BUILTIN_THEMES[id];

  it.each(Object.entries(rungs))('has the canvas value for the %s rung', (rung, value) => {
    expect(builtin.tokens[THEME_LADDER[rung as LadderRung]]).toBe(value);
  });

  it('has the canvas production colour', () => {
    expect(builtin.env.production).toBe(production);
  });
});
