import { describe, expect, it } from 'vitest';

import { diagramSvg, type DiagramColors } from '../export/svg';
import { layoutDiagram } from '../layout/layout';
import { buildModel, type DiagramModel } from '../model/model';
import { nodeSize } from '../model/sizes';
import type { DiagramLayout } from '../composables/session';
import { POSTGRES_SCOPE, postgresShop, structure } from './fixtures';

// The diagram as a standalone SVG (WP 5.8 plan §2.8, ERD-3): drawn from the model and the layout, every server string
// shown with its controls as escapes and then XML-escaped, ids generated, nothing that runs or loads.

const COLORS: DiagramColors = {
  background: '#ffffff',
  surface: '#fafafa',
  text: '#111113',
  muted: '#52525b',
  line: '#e4e4e7',
  strong: '#d4d4d8',
};
const LABELS = {
  pk: 'PK',
  fk: 'FK',
  uq: 'UQ',
  more: (n: number) => `+${n} more`,
  elsewhere: 'in another schema',
  notLoaded: 'not loaded',
};
const HOSTILE = '</text><script>alert(1)</script>';

function placed(model: DiagramModel): DiagramLayout {
  const sizes = model.tables.map((t) => nodeSize(t, false));
  const index = new Map(model.tables.map((t, i) => [t.key, i]));
  const result = layoutDiagram({
    nodes: sizes.map((s, id) => ({ id, ...s })),
    edges: model.edges.flatMap((e) => {
      const from = index.get(e.to.key);
      const to = index.get(e.from.key);
      return from === undefined || to === undefined ? [] : [{ from, to }];
    }),
  });
  const boxes = new Map(
    model.tables.map((t, i) => [
      t.key,
      { ...(result.positions[i] ?? { x: 0, y: 0 }), ...(sizes[i] ?? { width: 0, height: 0 }) },
    ]),
  );
  return { boxes, bounds: { x: 0, y: 0, width: result.width, height: result.height }, runner: 'inline' };
}

const parse = (svg: string): Document => new DOMParser().parseFromString(svg, 'image/svg+xml');

const shop = buildModel(postgresShop, POSTGRES_SCOPE, true);
const shopLayout = placed(shop);
const whole = (model = shop, layout = shopLayout) =>
  diagramSvg({ model, layout, colors: COLORS, labels: LABELS, area: layout.bounds, compact: false });

describe('diagramSvg', () => {
  it('is a standalone SVG that parses, with every table and key of the area', () => {
    const svg = whole();
    const doc = parse(svg);
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(doc.documentElement.tagName).toBe('svg');
    expect(doc.documentElement.getAttribute('xmlns')).toBe('http://www.w3.org/2000/svg');
    for (const table of shop.tables.filter((t) => !t.stub)) expect(svg).toContain(`>${table.ref.name}<`);
    expect(doc.querySelectorAll('[data-edge]')).toHaveLength(shop.edges.length);
    expect(svg).toContain(`fill="${COLORS.surface}"`);
    expect(svg).toContain(`stroke="${COLORS.strong}"`);
  });

  it('holds nothing that runs or loads: no script, foreignObject, link, image, style attribute or id', () => {
    const svg = whole();
    expect(svg).not.toMatch(
      /<script|<foreignObject|<a[\s>]|<image|\shref=|xlink:|\sstyle=|\sid=|url\(|@import|on\w+=/i,
    );
  });

  it('escapes a hostile table, column and comment, and shows control characters as escapes', () => {
    const hostile = buildModel(
      [
        structure(HOSTILE, {
          columns: [{ name: 'note\u202Eevil', type: '"/><script>' }, 'a\u0000b'],
          comment: ']]> & <b>',
        }),
      ],
      POSTGRES_SCOPE,
      true,
    );
    const svg = whole(hostile, placed(hostile));
    const doc = parse(svg);
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(doc.getElementsByTagName('script')).toHaveLength(0);
    expect(svg).not.toContain('<script');
    expect(svg).toContain('&lt;/text&gt;&lt;script&gt;');
    expect(doc.documentElement.textContent).toContain('note\\u{202E}');
    expect(svg).not.toContain('\u202E');
    expect(svg).not.toContain('\u0000');
    expect(doc.documentElement.textContent).toContain('a\\u{0000}b');
  });

  it('escapes the colours too', () => {
    const svg = diagramSvg({
      model: shop,
      layout: shopLayout,
      colors: { ...COLORS, surface: '"/><script>' },
      labels: LABELS,
      area: shopLayout.bounds,
      compact: false,
    });
    expect(svg).not.toContain('<script');
    expect(parse(svg).getElementsByTagName('parsererror')).toHaveLength(0);
  });

  it('draws only the tables a view’s area holds, sized to that area', () => {
    const first = shopLayout.boxes.get(shop.tables[0]?.key ?? '');
    if (!first) throw new Error('no box');
    const area = { x: first.x, y: first.y, width: first.width, height: first.height };
    const svg = diagramSvg({
      model: shop,
      layout: shopLayout,
      colors: COLORS,
      labels: LABELS,
      area,
      compact: false,
    });
    const doc = parse(svg);
    expect(doc.querySelectorAll('[data-table]').length).toBeLessThan(shop.tables.length);
    expect(doc.querySelectorAll('[data-table]').length).toBeGreaterThan(0);
    expect(doc.documentElement.getAttribute('width')).toBe(String(Math.ceil(area.width + 32)));
  });

  it('draws key columns only in compact mode', () => {
    const svg = diagramSvg({
      model: shop,
      layout: shopLayout,
      colors: COLORS,
      labels: LABELS,
      area: shopLayout.bounds,
      compact: true,
    });
    expect(svg).not.toContain('>body<');
    expect(svg).toContain('>coupon_id<');
  });
});
