import { describe, expect, it } from 'vitest';

import { applyThemeToElement, themeBackgroundHex, themeVariables } from '../apply';
import { BUILTIN_THEMES } from '../builtins';

const { 'graphite-light': light, nord } = BUILTIN_THEMES;

describe('themeVariables', () => {
  it('lists every token of every group as a custom property', () => {
    const variables = themeVariables(light);
    expect(variables).toHaveLength(90); // 46 UI, 8 editor, 11 grid and 25 environment tokens
    expect(variables).toContainEqual(['--background', '#ffffff']);
    expect(variables).toContainEqual(['--warning', light.tokens.warning]);
    expect(variables).toContainEqual(['--editor-keyword', light.editor.keyword]);
    expect(variables).toContainEqual(['--grid-selection', light.grid.selection]);
    expect(variables).toContainEqual(['--env-production-foreground', '#ffffff']);
    expect(variables).toContainEqual(['--accent-strong', light.tokens['accent-strong']]);
    expect(variables).toContainEqual(['--env-production-soft', light.env['production-soft']]);
  });
});

describe('applyThemeToElement', () => {
  it('writes every token, data-theme and the dark class, and switches back cleanly', () => {
    const root = document.createElement('div');
    applyThemeToElement(root, nord);
    expect(root.dataset['theme']).toBe('nord');
    expect(root.classList.contains('dark')).toBe(true);
    for (const [name, value] of themeVariables(nord)) expect(root.style.getPropertyValue(name)).toBe(value);

    applyThemeToElement(root, light);
    expect(root.dataset['theme']).toBe('graphite-light');
    expect(root.classList.contains('dark')).toBe(false);
    for (const [name, value] of themeVariables(light)) expect(root.style.getPropertyValue(name)).toBe(value);
  });
});

describe('themeBackgroundHex', () => {
  it("gives the theme's frame, the colour around the inset panel, as #rrggbb", () => {
    expect(themeBackgroundHex(light)).toBe('#f4f4f5');
    expect(themeBackgroundHex(BUILTIN_THEMES.graphite)).toBe('#0b0b0c');
    expect(themeBackgroundHex(nord)).toBe('#3b4252');
  });

  it('composites a translucent frame over white or black by kind', () => {
    expect(themeBackgroundHex({ ...nord, tokens: { ...nord.tokens, sidebar: '#ffffff00' } })).toBe('#000000');
    expect(themeBackgroundHex({ ...light, tokens: { ...light.tokens, sidebar: '#00000000' } })).toBe(
      '#ffffff',
    );
  });
});
