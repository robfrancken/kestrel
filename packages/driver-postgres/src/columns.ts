import type { ColumnMeta } from '@suite/contracts';

import { arrayType, builtinType, domainType, enumType, otherType, type PgType } from './types';

// Column metadata for a result (spec 02 §2.5, WP 1.1 item 3): type names from the OID map plus a cached `pg_type`
// lookup for enums, domains and arrays, and `source` from one `pg_attribute` lookup per result.

/** What the server's RowDescription says about one column. */
export interface FieldInfo {
  name: string;
  dataTypeID: number;
  /** 0 when the column isn't a plain table column. */
  tableID: number;
  columnID: number;
}

/** `pg_type` rows, as raw text. */
export interface TypeRow {
  oid: string;
  typname: string;
  typtype: string;
  typelem: string;
  typbasetype: string;
  typcategory: string;
}

/** `pg_attribute` rows joined to their table, as raw text. */
export interface AttributeRow {
  table_oid: string;
  attnum: string;
  attname: string;
  attnotnull: string;
  relname: string;
  nspname: string;
}

export interface CatalogLookup {
  /** The types with these OIDs, and every element or base type they lead to. */
  types(oids: number[]): Promise<TypeRow[]>;
  /** The live columns of these tables. */
  attributes(tableOids: number[]): Promise<AttributeRow[]>;
}

export const TYPES_SQL = `WITH RECURSIVE t AS (
  SELECT oid, typname, typtype, typelem, typbasetype, typcategory FROM pg_catalog.pg_type WHERE oid = ANY($1::oid[])
  UNION
  SELECT p.oid, p.typname, p.typtype, p.typelem, p.typbasetype, p.typcategory
  FROM pg_catalog.pg_type p JOIN t ON p.oid = t.typelem OR p.oid = t.typbasetype
)
SELECT oid::text, typname, typtype::text, typelem::text, typbasetype::text, typcategory::text FROM t`;

export const ATTRIBUTES_SQL = `SELECT a.attrelid::text AS table_oid, a.attnum::text, a.attname, a.attnotnull::text,
  c.relname, n.nspname
FROM pg_catalog.pg_attribute a
JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
WHERE a.attrelid = ANY($1::oid[]) AND a.attnum > 0 AND NOT a.attisdropped`;

export class ColumnResolver {
  /** User-defined types by OID, for the session's lifetime: an OID always names the same type. */
  private readonly cache = new Map<number, PgType>();

  constructor(private readonly lookup: CatalogLookup) {}

  async describe(
    fields: FieldInfo[],
    database: string | null,
  ): Promise<{ columns: ColumnMeta[]; types: PgType[] }> {
    await this.loadTypes(fields.map((f) => f.dataTypeID));
    const tables = [...new Set(fields.map((f) => f.tableID).filter((oid) => oid !== 0))];
    const attributes = new Map<string, AttributeRow>();
    if (tables.length > 0)
      for (const row of await this.lookup.attributes(tables))
        attributes.set(`${row.table_oid}:${row.attnum}`, row);
    const types = fields.map((f) => this.typeOf(f.dataTypeID));
    const columns = fields.map((f, i): ColumnMeta => {
      const type = types[i] ?? otherType(f.dataTypeID, `oid:${f.dataTypeID}`);
      const attribute = f.tableID === 0 ? undefined : attributes.get(`${f.tableID}:${f.columnID}`);
      return {
        name: f.name,
        typeName: type.name,
        kind: type.kind,
        nullable: attribute ? attribute.attnotnull !== 't' && attribute.attnotnull !== 'true' : null,
        source: attribute
          ? { database, schema: attribute.nspname, table: attribute.relname, column: attribute.attname }
          : null,
      };
    });
    return { columns, types };
  }

  typeOf(oid: number): PgType {
    return builtinType(oid) ?? this.cache.get(oid) ?? otherType(oid, `oid:${oid}`);
  }

  private async loadTypes(oids: number[]): Promise<void> {
    const missing = [...new Set(oids)].filter((oid) => !builtinType(oid) && !this.cache.has(oid));
    if (missing.length === 0) return;
    const rows = new Map((await this.lookup.types(missing)).map((row) => [Number(row.oid), row]));
    const resolve = (oid: number, depth: number): PgType => {
      const known = builtinType(oid) ?? this.cache.get(oid);
      if (known) return known;
      const row = rows.get(oid);
      if (!row || depth > 10) return otherType(oid, `oid:${oid}`);
      let type: PgType;
      if (row.typtype === 'd')
        type = domainType(oid, row.typname, resolve(Number(row.typbasetype), depth + 1));
      else if (row.typcategory === 'A' && row.typelem !== '0')
        type = arrayType(oid, resolve(Number(row.typelem), depth + 1));
      else if (row.typtype === 'e') type = enumType(oid, row.typname);
      else type = otherType(oid, row.typname);
      this.cache.set(oid, type);
      return type;
    };
    for (const oid of missing) resolve(oid, 0);
  }
}
