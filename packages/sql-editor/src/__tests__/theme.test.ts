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
