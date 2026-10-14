import { BUILTIN_THEME_IDS, THEME_GROUPS, type Theme, type ThemeGroup } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { BUILTIN_THEMES, builtinTheme, isBuiltinThemeId } from '../builtins';
import { PENDING_THEME_IDS } from '../interim';
import { baseFor, resolveTheme } from '../resolve';

const GROUPS = Object.keys(THEME_GROUPS) as ThemeGroup[];
const files = import.meta.glob<Record<string, unknown>>('../*.ts', { eager: true });

describe('built-in themes', () => {
  it('are listed in BUILTIN_THEME_IDS order', () => {
    expect(Object.keys(BUILTIN_THEMES)).toEqual([...BUILTIN_THEME_IDS]);
  });

  describe.each(BUILTIN_THEME_IDS)('%s', (id) => {
    const theme = BUILTIN_THEMES[id];

    it('has its id and, unless its palette is pending (D5), lives in a file of that name', () => {
      expect(theme.id).toBe(id);
      const exported = Object.values(files[`../${id}.ts`] ?? {}) as { id?: unknown }[];
      expect(exported.map((value) => value.id)).toEqual(PENDING_THEME_IDS.has(id) ? [] : [id]);
    });

    it.each(GROUPS)('sets every %s token and nothing else', (group) => {
      expect(Object.keys(theme[group]).sort()).toEqual([...THEME_GROUPS[group].keys].sort());
    });
  });

  it('are found by id', () => {
    expect(builtinTheme('nord')).toBe(BUILTIN_THEMES.nord);
    expect(builtinTheme('custom:nord')).toBeNull();
    expect(builtinTheme('toString')).toBeNull();
    // Retired ids (design-language design DL3) find their Graphite twin; they are not built-in ids themselves.
    expect(builtinTheme('light')).toBe(BUILTIN_THEMES['graphite-light']);
    expect(builtinTheme('dark')).toBe(BUILTIN_THEMES.graphite);
    expect(isBuiltinThemeId('light')).toBe(false);
    expect(isBuiltinThemeId('hc-dark')).toBe(true);
    expect(isBuiltinThemeId('constructor')).toBe(false);
  });
});

describe('resolveTheme', () => {
  const base = BUILTIN_THEMES.graphite;

  it('takes missing tokens from the base and keeps its own', () => {
    const theme: Theme = {
      id: 'custom:midnight',
      name: 'Midnight',
      kind: 'dark',
      tokens: { primary: '#88c0d0' },
      editor: { keyword: '#b48ead' },
    };
    const resolved = resolveTheme(theme, base);
    expect(resolved).toMatchObject({ id: 'custom:midnight', name: 'Midnight', kind: 'dark' });
    expect(resolved.tokens.primary).toBe('#88c0d0');
    expect(resolved.editor.keyword).toBe('#b48ead');
    expect(resolved.tokens.background).toBe(base.tokens.background);
    expect(resolved.grid).toEqual(base.grid);
    expect(resolved.env).toEqual(base.env);
  });

  it('drops keys outside the token lists', () => {
    const resolved = resolveTheme(
      {
        version: 1,
        id: 'custom:odd',
        name: 'Odd',
        kind: 'dark',
        tokens: { 'not-a-token': '#000000', foreground: '#eeeeee' },
        grid: { selection: '#22446680', bogus: '#ffffff' },
      },
      base,
    );
    expect(Object.keys(resolved.tokens).sort()).toEqual([...THEME_GROUPS.tokens.keys].sort());
    expect(Object.keys(resolved.grid).sort()).toEqual([...THEME_GROUPS.grid.keys].sort());
    expect(resolved.tokens.foreground).toBe('#eeeeee');
    expect(resolved.grid.selection).toBe('#22446680');
  });

  it("doesn't share objects with the base", () => {
    const resolved = resolveTheme({ id: 'custom:copy', name: 'Copy', kind: 'dark', tokens: {} }, base);
    expect(resolved.tokens).not.toBe(base.tokens);
    expect(resolved.env).not.toBe(base.env);
  });
});

describe('baseFor', () => {
  it('uses a built-in named by extends', () => {
    expect(baseFor({ kind: 'dark', extends: 'nord' })).toBe(BUILTIN_THEMES.nord);
    expect(baseFor({ kind: 'dark', extends: 'light' })).toBe(BUILTIN_THEMES['graphite-light']);
  });

  it("falls back to the kind's default", () => {
    expect(baseFor({ kind: 'dark', extends: 'nope' })).toBe(BUILTIN_THEMES.graphite);
    expect(baseFor({ kind: 'light' })).toBe(BUILTIN_THEMES['graphite-light']);
    expect(baseFor({ kind: 'light', extends: 'custom:other' })).toBe(BUILTIN_THEMES['graphite-light']);
  });
});
