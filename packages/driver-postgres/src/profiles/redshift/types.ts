import type { ColumnMeta } from '@suite/contracts';

import type { FieldInfo } from '#driver-postgres/columns';
import { builtinType, otherType, type PgType } from '#driver-postgres/types';
import type { ColumnTypes } from '../types';

// Redshift's result-column types (WP 5.6 plan §2.3): Postgres's built-ins plus a fixed table of Redshift's own. It has
// no typcategory and no arrays for a `pg_type` lookup, so nothing is asked of the server. Its columns get no
// nullability or source: a query result isn't editable, but table browsing is.

const scalar = (oid: number, name: string, kind: PgType['kind'], base = name): [number, PgType] => [
  oid,
  { oid, name, kind, base, element: null },
];

const REDSHIFT_TYPES = new Map<number, PgType>([
  scalar(4000, 'super', 'json'),
  // VARBYTE prints plain hex (values.ts).
  scalar(6551, 'varbyte', 'binary'),
  scalar(3000, 'geometry', 'other'),
  scalar(3999, 'geometry', 'other'),
  scalar(3001, 'geography', 'other'),
  scalar(2935, 'hllsketch', 'other'),
  scalar(1188, 'interval year to month', 'interval'),
  scalar(1190, 'interval day to second', 'interval'),
]);

export class RedshiftTypes implements ColumnTypes {
  typeOf(oid: number): PgType {
    return builtinType(oid) ?? REDSHIFT_TYPES.get(oid) ?? otherType(oid, `oid:${oid}`);
  }

  describe(fields: FieldInfo[]): Promise<{ columns: ColumnMeta[]; types: PgType[] }> {
    const types = fields.map((field) => this.typeOf(field.dataTypeID));
    const columns = fields.map((field, i): ColumnMeta => ({
      name: field.name,
      typeName: types[i]!.name,
      kind: types[i]!.kind,
      nullable: null,
      source: null,
    }));
    return Promise.resolve({ columns, types });
  }
}
