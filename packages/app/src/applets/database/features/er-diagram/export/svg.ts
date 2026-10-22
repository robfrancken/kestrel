import { escapeXml, tokenColors } from '#app/shared/svg';
import { nodeText, tableLabel } from '../composables/labels';
import type { DiagramLayout } from '../composables/session';
import type { DiagramModel } from '../model/model';
import { NODE_HEADER, NODE_ROW } from '../model/sizes';
import { anchorRow, edgeGeometry, endMarks } from '../view/edges';
import { intersects, type Rect } from '../view/viewport';

// The diagram as an image file (WP 5.8 plan §2.8, ERD-3): a standalone SVG of the view or the whole diagram, with the
// theme's colours written in; the PNG is drawn from it (shared/svg.ts). Every server string (table, column, schema and
// type names) shows its control characters as escapes (labels.ts) and is then XML-escaped, colours too. The SVG holds
// no script, foreignObject, link, image, style attribute or id, so nothing in it runs or loads when it's opened.

/** The theme's colours the image is drawn in, as CSS colour values. */
export interface DiagramColors {
  background: string;
  /** A table's fill. */
  surface: string;
  text: string;
  /** Markers, types and notes. */
  muted: string;
  /** The line under a table's header. */
  line: string;
  /** Tables' outlines and the edges. */
  strong: string;
}

/** The CSS variables behind the tokens the canvas uses (ui-kit's styles.css). */
const TOKENS: Record<keyof DiagramColors, string> = {
  background: '--background',
  surface: '--card',
  text: '--foreground',
  muted: '--muted-foreground',
  line: '--border',
  strong: '--input',
};

/** For a token the document doesn't define: no fill, lines and text in the viewer's default colour. */
const MISSING: DiagramColors = {
  background: 'none',
  surface: 'none',
  text: 'currentColor',
  muted: 'currentColor',
  line: 'currentColor',
  strong: 'currentColor',
};

export const diagramColors = (root?: Element): DiagramColors => tokenColors(TOKENS, MISSING, root);

/** The words the image uses, from the locale file. */
export interface DiagramLabels {
  pk: string;
  fk: string;
  uq: string;
  more(n: number): string;
  elsewhere: string;
  notLoaded: string;
}

export interface DiagramSvgInput {
  model: DiagramModel;
  layout: DiagramLayout;
  colors: DiagramColors;
  labels: DiagramLabels;
  /** The part of the world to draw: the view, or the layout's bounds. */
  area: Rect;
  compact: boolean;
}

const PADDING = 16;
const FONT = 'Geist Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const n = (value: number): string => String(Math.round(value * 10) / 10);

export function diagramSvg({ model, layout, colors, labels, area, compact }: DiagramSvgInput): string {
  const c = {
    background: escapeXml(colors.background),
    surface: escapeXml(colors.surface),
    text: escapeXml(colors.text),
    muted: escapeXml(colors.muted),
    line: escapeXml(colors.line),
    strong: escapeXml(colors.strong),
  };
  const tables = new Map(model.tables.map((t) => [t.key, t]));
  const p = model.scope;
  const parts: string[] = [];

  for (const edge of model.edges) {
    const from = layout.boxes.get(edge.from.key);
    const to = layout.boxes.get(edge.to.key);
    const fromTable = tables.get(edge.from.key);
    const toTable = tables.get(edge.to.key);
    if (!from || !to || !fromTable || !toTable) continue;
    const x = Math.min(from.x, to.x);
    const y = Math.min(from.y, to.y);
    const span = {
      x,
      y,
      width: Math.max(from.x + from.width, to.x + to.width) - x,
      height: Math.max(from.y + from.height, to.y + to.height) - y,
    };
    if (!intersects(area, span)) continue;
    const g = edgeGeometry(
      from,
      anchorRow(fromTable, edge.from.columns[0], compact),
      to,
      anchorRow(toTable, edge.to.columns[0], compact),
      edge.self,
    );
    const child = endMarks(g.start, g.startSide, { many: edge.many, optional: false });
    const parent = endMarks(g.end, g.endSide, { many: false, optional: edge.optional });
    parts.push(
      `<g data-edge="" fill="none" stroke="${c.strong}">`,
      `<path d="${g.d}"/><path d="${child.lines}${parent.lines}"/>`,
      parent.circle
        ? `<circle cx="${n(parent.circle.cx)}" cy="${n(parent.circle.cy)}" r="${parent.circle.r}" fill="${c.background}"/>`
        : '',
      '</g>',
    );
  }

  for (const table of model.tables) {
    const box = layout.boxes.get(table.key);
    if (!box || !intersects(area, box)) continue;
    const text = nodeText(table, box.width, compact, (kind) => labels[kind]);
    const here = table.ref.database === p.database && table.ref.schema === p.schema;
    parts.push(
      `<g data-table="" transform="translate(${n(box.x)} ${n(box.y)})">`,
      `<title>${escapeXml(tableLabel(table))}</title>`,
      `<rect width="${n(box.width)}" height="${n(box.height)}" rx="5" fill="${c.surface}" stroke="${c.strong}"${table.stub ? ' stroke-dasharray="4 3"' : ''}/>`,
      `<path d="M1 ${NODE_HEADER}H${n(box.width - 1)}" stroke="${c.line}"/>`,
      `<text x="10" y="18" fill="${c.text}" font-weight="600">${escapeXml(text.header)}</text>`,
    );
    if (table.stub)
      parts.push(
        `<text x="10" y="${NODE_HEADER + 14}" fill="${c.muted}">${escapeXml(here ? labels.notLoaded : labels.elsewhere)}</text>`,
      );
    text.rows.forEach((row, i) => {
      const y = NODE_HEADER + i * NODE_ROW + 14;
      parts.push(
        `<text x="10" y="${y}" fill="${c.muted}">${escapeXml(row.marker)}</text>`,
        `<text x="34" y="${y}" fill="${c.text}">${escapeXml(row.name)}</text>`,
        `<text x="${n(box.width - 10)}" y="${y}" fill="${c.muted}" text-anchor="end">${escapeXml(row.type)}</text>`,
      );
    });
    if (text.hidden > 0)
      parts.push(
        `<text x="10" y="${NODE_HEADER + text.rows.length * NODE_ROW + 14}" fill="${c.muted}">${escapeXml(labels.more(text.hidden))}</text>`,
      );
    parts.push('</g>');
  }

  const width = Math.ceil(area.width + 2 * PADDING);
  const height = Math.ceil(area.height + 2 * PADDING);
  const title = [p.database, p.schema].filter((part): part is string => part !== null).join('.');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<title>${escapeXml(title)}</title>`,
    `<rect width="100%" height="100%" fill="${c.background}"/>`,
    `<g font-family="${FONT}" font-size="12" transform="translate(${n(PADDING - area.x)} ${n(PADDING - area.y)})">`,
    ...parts,
    '</g></svg>',
  ].join('');
}
