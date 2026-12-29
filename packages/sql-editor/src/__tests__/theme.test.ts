import { afterEach, describe, expect, it } from 'vitest';

import { editorTheme, highlightStyle, MONOSPACE } from '../cm/theme';
import { mountEditor, SETTINGS } from './helpers';

afterEach(() => {
  document.body.innerHTML = '';
  document.documentElement.classList.remove('dark');
});

/** `rgb(from var(--token) r g b / min(alpha, 0.35))`: a token's colour with its alpha capped. */
const CAPPED = /rgb\(from var\(--[\w-]+\) r g b \/ min\(alpha, 0\.35\)\)/g;
const capped = (token: string): string => `rgb(from var(--${token}) r g b / min(alpha, 0.35))`;

/** Every CSS rule CodeMirror's style-mod has put in the document. */
const injectedCss = (): string =>
  [...document.querySelectorAll('style')].map((style) => style.textContent ?? '').join('\n') +
  [...document.adoptedStyleSheets]
    .flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText))
    .join('\n');

describe('theme (acceptance criterion 6)', () => {
  it('colours syntax from the editor tokens', () => {
    const css = highlightStyle.module?.getRules() ?? '';
    for (const token of ['keyword', 'string', 'number', 'comment', 'operator', 'function']) {
      expect(css).toContain(`var(--editor-${token})`);
    }
  });

  it('uses only tokens, never literal colours, so light and dark both follow ui-kit', () => {
    const { spec } = editorTheme(SETTINGS);
    const text = JSON.stringify(spec);
    // A token with its alpha capped (CSS relative colour syntax) names no colour of its own.
    const literal = text.replace(CAPPED, '');
    expect(text).toContain('var(--editor-current-statement)');
    expect(text).toContain('var(--editor-error)');
    expect(text).toContain('var(--background)');
    expect(literal).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(|oklch\(/i);
    expect(highlightStyle.module?.getRules()).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(|oklch\(/i);
  });

  it('sits on the design language ladder, every var(--x) a known token', () => {
    const spec = editorTheme(SETTINGS).spec as Record<string, Record<string, string>>;
    const known = new Set([
      'background',
      'foreground',
      'text-3',
      'line-faint',
      'accent-soft',
      'accent-ring',
      'warning-soft',
      'popover',
      'popover-foreground',
      'border',
      'input',
      'card',
      'muted-foreground',
      'suite-radius-card',
      'suite-radius-control',
      'suite-font-mono',
      'editor-current-statement',
      'editor-error',
    ]);
    const used = [...JSON.stringify(spec).matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!.slice(2));
    for (const name of used) expect(known, name).toContain(name);

    expect(spec['&']).toMatchObject({ backgroundColor: 'var(--background)' });
    expect(spec['.cm-gutters']).toEqual({
      backgroundColor: 'var(--background)',
      color: 'var(--text-3)',
      border: 'none',
    });
    // Line backgrounds and the selection sit under or over the text: an opaque token (an imported theme's, or the
    // high-contrast themes' line-faint) is capped so the glyphs always show through.
    // The current line shows only while the editor has the focus, and its number shares the band (calm-UI pass).
    expect(spec['.cm-activeLine']).toEqual({ backgroundColor: 'transparent' });
    expect(spec['&.cm-focused .cm-activeLine']).toEqual({ backgroundColor: capped('line-faint') });
    expect(spec['&.cm-focused .cm-activeLineGutter']).toEqual({
      backgroundColor: capped('line-faint'),
      color: 'var(--foreground)',
    });
    const selection =
      spec[
        '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection'
      ];
    expect(selection).toEqual({ backgroundColor: capped('accent-soft') });
    // Other occurrences of the selected text: an outline, so they never read as part of the selection.
    expect(spec['.cm-selectionMatch']).toEqual({
      backgroundColor: 'transparent',
      outline: '1px solid var(--accent-ring)',
    });
    // The selection layer paints above the line backgrounds (its inline z-index -1 is overridden) and lets the
    // pointer through: CodeMirror listens on the content, so a click on selected text must land there.
    expect(spec['.cm-selectionLayer']).toEqual({ zIndex: '1 !important', pointerEvents: 'none' });
    expect(spec['.cm-matchingBracket, &.cm-focused .cm-matchingBracket']).toMatchObject({
      outline: '1px solid var(--accent-ring)',
    });
    expect(spec['.cm-searchMatch']).toMatchObject({ backgroundColor: 'var(--warning-soft)' });
    expect(spec['.cm-tooltip']).toMatchObject({
      backgroundColor: 'var(--popover)',
      border: '1px solid var(--border)',
      borderRadius: 'var(--suite-radius-card)',
    });
    expect(spec['.cm-tooltip-autocomplete > ul > li[aria-selected]']).toMatchObject({
      backgroundColor: 'var(--accent-soft)',
      outline: '1px solid var(--accent-ring)',
    });
    expect(spec['.cm-run-hint']).toMatchObject({
      border: '1px solid var(--input)',
      fontFamily: 'var(--suite-font-mono)',
      fontSize: '11px',
      backgroundColor: 'transparent',
    });
    expect(spec['.cm-panel input, .cm-panel button, .cm-textfield, .cm-button']).toMatchObject({
      backgroundColor: 'var(--card)',
      borderRadius: 'var(--suite-radius-control)',
    });
  });

  it('lifts the selection layer above line backgrounds in the injected CSS, without catching the pointer', async () => {
    const { wrapper } = await mountEditor({ modelValue: 'SELECT 1;', settings: SETTINGS });
    expect(injectedCss()).toMatch(/\.cm-selectionLayer\s*\{[^}]*z-index:\s*1 !important/);
    expect(injectedCss()).toMatch(/\.cm-selectionLayer\s*\{[^}]*pointer-events:\s*none/);
    wrapper.unmount();
  });

  it('applies the font settings, with the ui-kit mono stack (Geist Mono) by default', () => {
    expect(JSON.stringify(editorTheme(SETTINGS).spec)).toContain(JSON.stringify(MONOSPACE).slice(1, -1));
    expect(MONOSPACE).toBe('var(--suite-font-mono, ui-monospace, monospace)');
    const custom = JSON.stringify(editorTheme({ ...SETTINGS, fontFamily: 'Fira Code', fontSize: 16 }).spec);
    expect(custom).toContain('\\"Fira Code\\", monospace');
    expect(custom).toContain('16px');
  });

  it('is mounted in the editor, in light and in dark', async () => {
    for (const dark of [false, true]) {
      document.documentElement.classList.toggle('dark', dark);
      const { wrapper, view } = await mountEditor({
        modelValue: 'SELECT 1;',
        settings: { ...SETTINGS, fontSize: 15 },
      });
      expect(injectedCss()).toContain('var(--editor-current-statement)');
      expect(injectedCss()).toContain('15px');
      expect(view.dom.className).toMatch(/ͼ/);
      await wrapper.setProps({ settings: { ...SETTINGS, fontSize: 18 } });
      expect(injectedCss()).toContain('18px');
      wrapper.unmount();
    }
  });
});
