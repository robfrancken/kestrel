import { brand, parseBrand } from '@suite/brand';
import { createMarkdownRenderer } from 'vitepress';
import { describe, expect, it } from 'vitest';

import { brandData, brandPageData, brandPlugin } from '../.vitepress/brand-plugin';
import config from '../.vitepress/config';

const ACME = parseBrand({
  ...brand,
  name: 'Acme Tools',
  applets: { database: { name: 'Gizmo', descriptor: 'Databases' } },
});

// VitePress's own renderer, so the plugin is tested next to VitePress's other markdown plugins.
const md = await createMarkdownRenderer('.', { config: (m) => m.use(brandPlugin, { brand: ACME }) });
const render = (source: string): string => md.render(source);
/** The text a reader sees: tags removed (code blocks are split into highlighted spans). */
const visible = (html: string): string => html.replace(/<[^>]+>/g, '');

describe('brandPlugin', () => {
  it('replaces {brand} in text, headings and link text', () => {
    const html = render('# Install {brand}\n\nOpen {brand} and [read about {brand}](./about.md).\n');
    expect(html).toMatch(/<h1 id="install-acme-tools"[^>]*>Install Acme Tools /);
    expect(html).toContain('Open Acme Tools and');
    expect(html).toContain('>read about Acme Tools</a>');
    expect(html).not.toContain('{brand}');
  });

  it('replaces {brand} in inline code, code blocks and raw HTML', () => {
    const html = render('Run `{brand} --help`.\n\n```sh\nbrew install {brand}\n```\n\n<p>{brand}</p>\n');
    expect(html).toContain('<code>Acme Tools --help</code>');
    expect(visible(html)).toContain('brew install Acme Tools');
    expect(html).toContain('<p>Acme Tools</p>');
    expect(html).not.toContain('{brand}');
  });

  it('keeps an escaped {!brand} as the literal placeholder, in text and in code', () => {
    const html = render(
      'Write `{!brand}` in text.\n\n```ts\nwithBrand("{!brand} Database");\n```\n\nThe {!brand} token.\n',
    );
    expect(html).not.toContain('Acme Tools');
    expect(html).not.toContain('{!brand}');
    // Split by an empty <wbr> element: the reader sees "{brand}", but Vue (which decodes HTML entities when it
    // compiles a page) can't turn it back into a literal placeholder in the built site.
    expect(html.match(/\{<wbr>brand\}/g)).toHaveLength(3);
  });
});

describe('applet placeholders', () => {
  it('fills {applet.<id>} and its descriptor and title', () => {
    const html = render(
      '# {brand} {applet.database}\n\n{applet.database.title}: {applet.database.descriptor}.\n',
    );
    expect(html).toMatch(/<h1 id="acme-tools-gizmo"[^>]*>Acme Tools Gizmo /);
    expect(html).toContain('Gizmo · Databases: Databases.');
    expect(brandPageData({ title: 'Why {applet.database}' }, ACME).title).toBe('Why Gizmo');
  });
});

describe('brandPlugin inside VitePress', () => {
  // VitePress reads `{...}` after text as HTML attributes (markdown-it-attrs); {brand} must be replaced first.
  it('replaces {brand} at the end of a heading and in a title on its own', () => {
    expect(md.render('## Why {brand}\n')).toMatch(/<h2 id="why-acme-tools"[^>]*>Why Acme Tools /);
    expect(md.parseInline('{brand}', {})[0]?.children?.[0]?.content).toBe('Acme Tools');
  });
});

describe('brandPageData', () => {
  it('replaces {brand} in the title, description and frontmatter', () => {
    const page = brandPageData(
      {
        title: 'Why {brand}',
        description: '{brand} is free',
        frontmatter: { hero: { name: '{brand}', actions: [{ text: 'Get {brand}' }] }, layout: 'home' },
      },
      ACME,
    );
    expect(page.title).toBe('Why Acme Tools');
    expect(page.description).toBe('Acme Tools is free');
    expect(page.frontmatter).toEqual({
      hero: { name: 'Acme Tools', actions: [{ text: 'Get Acme Tools' }] },
      layout: 'home',
    });
  });

  it('keeps an escaped {!brand} literal', () => {
    expect(brandPageData({ title: 'The {!brand} token' }, ACME).title).toBe('The {brand} token');
  });
});

describe('brandData', () => {
  // The shortcuts page imports .generated/commands.json, which writes {brand} like the pages do.
  const plugin = brandData(ACME);
  const transform = (code: string, id: string): string | null => plugin.transform(code, id);

  it('replaces {brand} in generated data files', () => {
    expect(transform('{"title":"Quit {brand}"}', '/x/docs/site/.generated/commands.json')).toBe(
      '{"title":"Quit Acme Tools"}',
    );
  });

  it('leaves other modules alone', () => {
    expect(transform('{"title":"Quit {brand}"}', '/x/docs/site/data.json')).toBeNull();
  });
});

describe('site config', () => {
  it('takes the site title from the brand', () => {
    expect(config.title).toBe(brand.name);
  });
});
