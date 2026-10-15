import { afterEach, describe, expect, it } from 'vitest';

import { editorTheme, highlightStyle, MONOSPACE } from '../cm/theme';
import { mountEditor, SETTINGS } from './helpers';

afterEach(() => {
  document.body.innerHTML = '';
  document.documentElement.classList.remove('dark');
});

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
    expect(text).toContain('var(--editor-current-statement)');
    expect(text).toContain('var(--editor-error)');
    expect(text).toContain('var(--background)');
    expect(text).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(|oklch\(/i);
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
    expect(spec['.cm-activeLine']).toMatchObject({ backgroundColor: 'var(--line-faint)' });
    expect(spec['.cm-activeLineGutter']).toMatchObject({
      backgroundColor: 'transparent',
      color: 'var(--foreground)',
    });
    const selection =
      spec[
        '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection'
      ];
    expect(selection).toEqual({ backgroundColor: 'var(--accent-soft)' });
    expect(spec['.cm-selectionMatch']).toEqual({ backgroundColor: 'var(--accent-soft)' });
    // The selection layer must paint above the opaque line backgrounds (inline z-index -1 is overridden).
    expect(spec['.cm-selectionLayer']).toEqual({ zIndex: '1 !important' });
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

  it('lifts the selection layer above line backgrounds in the injected CSS', async () => {
    const { wrapper } = await mountEditor({ modelValue: 'SELECT 1;', settings: SETTINGS });
    expect(injectedCss()).toMatch(/\.cm-selectionLayer\s*\{[^}]*z-index:\s*1 !important/);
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
