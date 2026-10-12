import type { MarkdownRenderer } from 'vitepress';

// Pages write {brand}, never the product name (`pnpm brand:check`). This markdown-it plugin puts the name from
// @suite/brand in its place at build time: in text, headings, link text, inline code, code blocks and raw HTML.
// To show the placeholder itself (contributor docs explaining it), write {!brand}: it renders as "{brand}", split by
// an empty <wbr> element. HTML entities wouldn't do: Vue decodes them when it compiles the page, so the built site
// would hold a literal "{brand}" again.

const PLACEHOLDER = '{brand}';
const ESCAPED = '{!brand}';
// Survives markdown-it's escaping and the syntax highlighter untouched; swapped for entities after rendering.
const KEEP = 'BRANDPLACEHOLDERKEEP';
const KEEP_HTML = '{<wbr>brand}';

type Token = ReturnType<MarkdownRenderer['parse']>[number];

function fill(text: string, name: string): string {
  return text.replaceAll(ESCAPED, KEEP).replaceAll(PLACEHOLDER, name);
}

function fillTokens(tokens: Token[], name: string): void {
  for (const token of tokens) {
    token.content = fill(token.content, name);
    if (token.info) token.info = fill(token.info, name);
    if (token.attrs) for (const attr of token.attrs) attr[1] = fill(attr[1], name);
    if (token.children) fillTokens(token.children, name);
  }
}

export function brandPlugin(md: MarkdownRenderer, options: { name: string }): void {
  // Straight after inline parsing, before VitePress's attribute syntax (markdown-it-attrs) reads a trailing
  // `{brand}` as `brand=""` on the element.
  md.core.ruler.after('inline', 'brand', (state) => {
    fillTokens(state.tokens, options.name);
  });
  const render = md.render.bind(md);
  md.render = (source, env) => render(source, env).replaceAll(KEEP, KEEP_HTML);
}

/** Replaces {brand} in every string of a page's data (title, description, frontmatter); {!brand} stays literal. */
export function brandPageData<T>(value: T, name: string): T {
  if (typeof value === 'string') return fill(value, name).replaceAll(KEEP, PLACEHOLDER) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => brandPageData(item, name)) as T;
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, brandPageData(item, name)]),
    ) as T;
  return value;
}

/** A Vite plugin that replaces {brand} in the generated data pages import (.generated/*.json) at build time. */
export function brandData(name: string): {
  name: string;
  enforce: 'pre';
  transform(code: string, id: string): string | null;
} {
  return {
    name: 'docs-brand-data',
    enforce: 'pre',
    transform: (code, id) => (/[\\/]\.generated[\\/][^\\/]+\.json$/.test(id) ? fill(code, name) : null),
  };
}
