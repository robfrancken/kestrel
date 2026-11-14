import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// Every <DocsScreenshot> on a page has its pictures in public/screenshots: the light one always, and the dark one
// unless the page marks it light-only (a secondary shot `pnpm docs:screenshots` takes in one theme, to keep the site
// small).

const root = fileURLToPath(new URL('..', import.meta.url));
const shots = `${root}/public/screenshots`;

function pages(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (['node_modules', 'public', '.vitepress', '__tests__', 'scripts'].includes(entry.name)) return [];
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return pages(path);
    return entry.name.endsWith('.md') ? [path] : [];
  });
}

const uses = pages(root).flatMap((page) =>
  [...readFileSync(page, 'utf8').matchAll(/<DocsScreenshot\b[^>]*>/g)].map(([tag]) => ({
    page: page.slice(root.length + 1),
    name: /\bname="([^"]+)"/.exec(tag)?.[1] ?? '',
    lightOnly: /\slight-only\b/.test(tag),
  })),
);

describe('DocsScreenshot pictures', () => {
  it('finds the screenshots the pages use', () => {
    expect(uses.length).toBeGreaterThan(0);
  });

  it.each(uses)('$page: $name has its pictures', ({ name, lightOnly }) => {
    expect(existsSync(`${shots}/${name}-light.png`)).toBe(true);
    expect(existsSync(`${shots}/${name}-dark.png`)).toBe(!lightOnly);
  });
});
