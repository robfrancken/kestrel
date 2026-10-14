/// <reference types="node" />
import { readFileSync } from 'node:fs';

// Reading src/styles.css in the CSS tests: the first block for a selector, and its custom properties.

export const stylesCss = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');

/** The body of the first top-level `<selector> { … }` block, without its braces. */
export function block(selector: string, css = stylesCss): string {
  const start = css.indexOf(`\n${selector} {`);
  if (start === -1) throw new Error(`No "${selector}" block in styles.css`);
  return css.slice(css.indexOf('{', start) + 1, css.indexOf('\n}', start));
}

/** Custom properties declared directly in the first `<selector> { … }` block, whitespace collapsed. */
export function declarations(selector: string, css = stylesCss): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of block(selector, css).matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
    if (match[1] && match[2]) found.set(match[1], match[2].replace(/\s+/g, ' ').trim());
  }
  return found;
}
