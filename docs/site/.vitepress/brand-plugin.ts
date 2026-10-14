import { withBrand, type Brand } from '@suite/brand';
import type { MarkdownRenderer } from 'vitepress';

// Pages write {brand} and {applet.<id>}, never the product or an applet name (`pnpm brand:check`). This markdown-it
// plugin fills them from @suite/brand (withBrand) at build time: in text, headings, link text, inline code, code
// blocks and raw HTML.
// To show the placeholder itself (contributor docs explaining it), write {!brand}: it renders as "{brand}", split by
// an empty <wbr> element. HTML entities wouldn't do: Vue decodes them when it compiles the page, so the built site
// would hold a literal "{brand}" again.

const PLACEHOLDER = '{brand}';
const ESCAPED = '{!brand}';
// Survives markdown-it's escaping and the syntax highlighter untouched; swapped for entities after rendering.
const KEEP = 'BRANDPLACEHOLDERKEEP';
const KEEP_HTML = '{<wbr>brand}';

type Token = ReturnType<MarkdownRenderer['parse']>[number];

function fill(text: string, brand: Brand): string {
  return withBrand(text.replaceAll(ESCAPED, KEEP), brand);
}

function fillTokens(tokens: Token[], brand: Brand): void {
  for (const token of tokens) {
    token.content = fill(token.content, brand);
    if (token.info) token.info = fill(token.info, brand);
    if (token.attrs) for (const attr of token.attrs) attr[1] = fill(attr[1], brand);
    if (token.children) fillTokens(token.children, brand);
  }
}

export function brandPlugin(md: MarkdownRenderer, options: { brand: Brand }): void {
  // Straight after inline parsing, before VitePress's attribute syntax (markdown-it-attrs) reads a trailing
  // `{brand}` as `brand=""` on the element.
  md.core.ruler.after('inline', 'brand', (state) => {
    fillTokens(state.tokens, options.brand);
  });
  const render = md.render.bind(md);
  md.render = (source, env) => render(source, env).replaceAll(KEEP, KEEP_HTML);
}

/** Fills the placeholders in every string of a page's data (title, description, frontmatter); {!brand} stays literal. */
export function brandPageData<T>(value: T, brand: Brand): T {
  if (typeof value === 'string') return fill(value, brand).replaceAll(KEEP, PLACEHOLDER) as T;
  if (Array.isArray(value)) return value.map((item: unknown) => brandPageData(item, brand)) as T;
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, brandPageData(item, brand)]),
    ) as T;
  return value;
}

/** A Vite plugin that fills the placeholders in the generated data pages import (.generated/*.json) at build time. */
export function brandData(brand: Brand): {
  name: string;
  enforce: 'pre';
  transform(code: string, id: string): string | null;
} {
  return {
    name: 'docs-brand-data',
    enforce: 'pre',
    transform: (code, id) => (/[\\/]\.generated[\\/][^\\/]+\.json$/.test(id) ? fill(code, brand) : null),
  };
}

/** The icon's file name in the site, under its base: the nav bar logo and the favicon link to it. */
export const ICON_FILE = 'logo.svg';

type IconRequestHandler = (
  req: { url?: string },
  res: { setHeader(name: string, value: string): void; end(body: string): void },
  next: () => void,
) => void;

/**
 * A Vite plugin that puts the app icon (drawn from brand.json's `icon`, @suite/brand/icon) at `<base>logo.svg`, for
 * the nav bar logo and the favicon: served by the dev server and written into the built site, so the site holds no
 * copy of the art to go stale.
 */
export function brandIcon(
  svg: string,
  base: string,
): {
  name: string;
  configureServer(server: { middlewares: { use(handler: IconRequestHandler): void } }): void;
  generateBundle(this: { emitFile(file: { type: 'asset'; fileName: string; source: string }): string }): void;
} {
  const url = `${base}${ICON_FILE}`;
  return {
    name: 'docs-brand-icon',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split('?')[0] !== url) return next();
        res.setHeader('Content-Type', 'image/svg+xml');
        res.end(svg);
      });
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: ICON_FILE, source: svg });
    },
  };
}
