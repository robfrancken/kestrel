import { describe, expect, it } from 'vitest';

import {
  CORE_METHODS,
  DIAGRAM_EXPORT_FORMATS,
  DIAGRAM_EXPORT_MAX_BYTES,
  SCHEMA_TABLES_MAX,
  SCHEMA_TABLES_MAX_BYTES,
  capSchemaTables,
  type TableStructure,
} from '../index';

// WP 5.8 (ER diagrams): schema.tables reads a whole scope's tables in one request, and diagram.export writes a diagram
// to a file the user chose.

const table = (name: string, comment: string | null = null): TableStructure => ({
  ref: { connectionId: 'c1', database: null, schema: 'public', name, kind: 'table' },
  columns: [
    {
      name: 'id',
      ordinal: 1,
      dataType: 'integer',
      baseType: 'integer',
      length: null,
      precision: null,
      scale: null,
      nullable: false,
      default: null,
      autoIncrement: true,
      identity: null,
      generated: null,
      comment: null,
      collation: null,
      enumValues: null,
      isPrimaryKey: true,
      foreignKey: null,
    },
  ],
  primaryKey: ['id'],
  indexes: [],
  foreignKeys: [
    {
      name: `${name}_parent_fk`,
      columns: ['parent_id', 'region'],
      referencedSchema: 'public',
      referencedTable: 'parents',
      referencedColumns: ['id', 'region'],
      onUpdate: 'noAction',
      onDelete: 'cascade',
    },
  ],
  referencedBy: [],
  checks: [],
  uniques: [],
  triggers: [],
  comment,
  info: {},
  definition: null,
});

describe('schema.tables (WP 5.8)', () => {
  const spec = CORE_METHODS['schema.tables'];

  it('takes one scope, and is owned by WP 5.8', () => {
    const params = { connectionId: 'c1', database: null, schema: 'public' };
    expect(spec.params.parse(params)).toEqual(params);
    expect(spec.params.safeParse({ connectionId: 'c1', database: 'app', schema: null }).success).toBe(true);
    expect(spec.params.safeParse({ connectionId: 'c1', schema: 'public' }).success, 'no database').toBe(
      false,
    );
    expect(spec.params.safeParse({ connectionId: 'c1', database: null }).success, 'no schema').toBe(false);
    expect(spec.impl).toBe('5.8');
  });

  it('answers a bounded list of table structures', () => {
    const answer = { items: [table('orders')], truncated: false };
    expect(spec.result.parse(answer)).toEqual(answer);
    expect(spec.result.safeParse({ items: [table('orders')] }).success, 'no truncated').toBe(false);
    const tooMany = Array.from({ length: SCHEMA_TABLES_MAX + 1 }, (_, i) => table(`t${i}`));
    expect(spec.result.safeParse({ items: tooMany, truncated: true }).success).toBe(false);
  });

  it('keeps every table when the scope is under both caps', () => {
    const tables = [table('a'), table('b'), table('c')];
    expect(capSchemaTables(tables)).toEqual({ items: tables, truncated: false });
    expect(capSchemaTables([])).toEqual({ items: [], truncated: false });
  });

  it('cuts at SCHEMA_TABLES_MAX tables, keeping their order', () => {
    const tables = Array.from({ length: SCHEMA_TABLES_MAX + 5 }, (_, i) => table(`t${i}`));
    const capped = capSchemaTables(tables);
    expect(capped.truncated).toBe(true);
    expect(capped.items).toHaveLength(SCHEMA_TABLES_MAX);
    expect(capped.items.at(-1)?.ref.name).toBe(`t${SCHEMA_TABLES_MAX - 1}`);
  });

  it('stops before the table that would take the answer past SCHEMA_TABLES_MAX_BYTES, counting UTF-8 bytes', () => {
    // Each comment is 1 MiB in UTF-8 but half that in UTF-16 code units: eight don't fit in 8 MiB with the rest.
    const wide = Array.from({ length: 10 }, (_, i) => table(`t${i}`, 'é'.repeat(512 * 1024)));
    const capped = capSchemaTables(wide);
    expect(capped.truncated).toBe(true);
    expect(capped.items.map((t) => t.ref.name)).toEqual(['t0', 't1', 't2', 't3', 't4', 't5', 't6']);
    const bytes = new TextEncoder().encode(JSON.stringify(capped)).length;
    expect(bytes).toBeLessThanOrEqual(SCHEMA_TABLES_MAX_BYTES);
  });

  it('answers nothing rather than one table that alone passes the byte cap', () => {
    const huge = table('huge', 'x'.repeat(SCHEMA_TABLES_MAX_BYTES));
    expect(capSchemaTables([huge, table('small')])).toEqual({ items: [], truncated: true });
  });
});

describe('diagram.export (WP 5.8)', () => {
  const spec = CORE_METHODS['diagram.export'];
  const svg = {
    path: '/Users/me/app-diagram.svg',
    format: 'svg',
    data: '<svg xmlns="http://www.w3.org/2000/svg"/>',
  };

  it('writes SVG, PNG or Mermaid text to an absolute path whose extension names the format', () => {
    expect(DIAGRAM_EXPORT_FORMATS).toEqual(['svg', 'png', 'mmd']);
    expect(spec.params.parse(svg)).toEqual(svg);
    expect(spec.params.safeParse({ ...svg, path: 'C:\\Users\\me\\App.SVG' }).success).toBe(true);
    const png = { path: '/Users/me/app.png', format: 'png', data: 'iVBORw0KGgo=' };
    expect(spec.params.safeParse(png).success).toBe(true);
    const mermaid = { path: '/Users/me/app.mmd', format: 'mmd', data: 'erDiagram\n  orders {\n  }\n' };
    expect(spec.params.safeParse(mermaid).success).toBe(true);
    expect(spec.result.parse(null)).toBeNull();
    expect(spec.impl).toBe('5.8');
  });

  it('refuses another format, a relative path, a mismatched extension, a PNG not in base64 and too much data', () => {
    const cases: [string, object][] = [
      ['a plan format', { format: 'json', path: '/Users/me/app.json' }],
      ['another format', { format: 'dbml', path: '/Users/me/app.dbml' }],
      ['a relative path', { path: 'app-diagram.svg' }],
      ['another extension', { path: '/Users/me/app-diagram.png' }],
      ['no extension', { path: '/Users/me/app-diagram' }],
      ['the extension only in a folder name', { path: '/Users/me/app.svg/x' }],
      ['a PNG that is not base64', { path: '/Users/me/app.png', format: 'png', data: 'not base64!' }],
      ['too much data', { data: 'é'.repeat(DIAGRAM_EXPORT_MAX_BYTES / 2 + 1) }],
    ];
    for (const [what, patch] of cases)
      expect(spec.params.safeParse({ ...svg, ...patch }).success, what).toBe(false);
  });

  it('takes data up to DIAGRAM_EXPORT_MAX_BYTES in UTF-8', () => {
    expect(spec.params.safeParse({ ...svg, data: 'é'.repeat(DIAGRAM_EXPORT_MAX_BYTES / 2) }).success).toBe(
      true,
    );
  });
});
