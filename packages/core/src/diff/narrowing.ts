import type { ColumnDef } from '@suite/contracts';

// Which column changes lose data (WP 5.12 §2.3, K3): a shorter length, a lower precision or scale, a type whose
// values don't all fit, an enum or set value gone, or NOT NULL added without a default. Unknown type pairs count as
// narrowing: a missed loss is worse than an extra confirmation.

/** Types of one ladder hold every value of the types below them. */
const LADDERS: Record<string, number>[] = [
  { tinyint: 1, int2: 2, smallint: 2, mediumint: 3, int: 4, int4: 4, integer: 4, bigint: 5, int8: 5 },
  {
    char: 1,
    character: 1,
    bpchar: 1,
    varchar: 1,
    'character varying': 1,
    nvarchar: 1,
    tinytext: 2,
    text: 3,
    mediumtext: 4,
    longtext: 5,
    clob: 5,
  },
  { real: 1, float4: 1, float: 1, 'double precision': 2, double: 2, float8: 2 },
  { tinyblob: 1, blob: 2, mediumblob: 3, longblob: 4, bytea: 4 },
];

/** At most `next` holds what `old` holds, by number (null = unbounded). */
const fits = (old: number | null, next: number | null): boolean =>
  next === null || (old !== null && next >= old);

function typeFits(old: ColumnDef, next: ColumnDef, oldType: string, nextType: string): boolean {
  const oldBase = old.baseType.toLowerCase();
  const nextBase = next.baseType.toLowerCase();
  if (oldType === nextType) return true;
  if (oldBase === nextBase) {
    if (old.enumValues !== null || next.enumValues !== null)
      return (old.enumValues ?? []).every((value) => next.enumValues?.includes(value) ?? false);
    return (
      fits(old.length, next.length) && fits(old.precision, next.precision) && fits(old.scale, next.scale)
    );
  }
  for (const ladder of LADDERS) {
    const from = ladder[oldBase];
    const to = ladder[nextBase];
    // Within the text ladder a length still has to fit: char(10) into varchar(5) loses.
    if (from !== undefined && to !== undefined)
      return to >= from && fits(old.length, to > from ? null : next.length);
  }
  return false;
}

/**
 * Whether changing the target's column `old` into the source's `next` can lose data. `oldType` and `nextType` are
 * the types as compared (the engine rules' normal form).
 */
export function narrows(old: ColumnDef, next: ColumnDef, oldType: string, nextType: string): boolean {
  if (!typeFits(old, next, oldType, nextType)) return true;
  return old.nullable && !next.nullable && next.default === null && !next.autoIncrement;
}
