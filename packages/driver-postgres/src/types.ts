import type { CellKind } from '@suite/contracts';

// Postgres types the driver knows without asking the server (spec 02 §2.5, WP 1.1 item 3): OID → name and CellKind.
// User-defined types (enums, domains, arrays of them) come from a cached `pg_type` lookup in columns.ts.

export interface PgType {
  oid: number;
  /** Display name: `pg_type.typname`, or `<element>[]` for arrays. */
  name: string;
  kind: CellKind;
  /** The built-in type the values are read as: the type itself, or a domain's base type. */
  base: string;
  /** Arrays: the element type. */
  element: PgType | null;
}

export const OID = {
  bool: 16,
  bytea: 17,
  char: 18,
  name: 19,
  int8: 20,
  int2: 21,
  int4: 23,
  regproc: 24,
  text: 25,
  oid: 26,
  xid: 28,
  cid: 29,
  json: 114,
  xml: 142,
  point: 600,
  cidr: 650,
  float4: 700,
  float8: 701,
  unknown: 705,
  money: 790,
  inet: 869,
  bpchar: 1042,
  varchar: 1043,
  date: 1082,
  time: 1083,
  timestamp: 1114,
  timestamptz: 1184,
  interval: 1186,
  timetz: 1266,
  numeric: 1700,
  regclass: 2205,
  uuid: 2950,
  jsonb: 3802,
  int4Array: 1007,
  int8Array: 1016,
  textArray: 1009,
  timestamptzArray: 1185,
} as const;

const SCALARS: [oid: number, name: string, kind: CellKind][] = [
  [16, 'bool', 'boolean'],
  [17, 'bytea', 'binary'],
  [18, 'char', 'text'],
  [19, 'name', 'text'],
  [20, 'int8', 'bigint'],
  [21, 'int2', 'number'],
  [23, 'int4', 'number'],
  [24, 'regproc', 'text'],
  [25, 'text', 'text'],
  [26, 'oid', 'number'],
  [28, 'xid', 'number'],
  [29, 'cid', 'number'],
  [114, 'json', 'json'],
  [142, 'xml', 'other'],
  [600, 'point', 'other'],
  [601, 'lseg', 'other'],
  [602, 'path', 'other'],
  [603, 'box', 'other'],
  [604, 'polygon', 'other'],
  [628, 'line', 'other'],
  [650, 'cidr', 'other'],
  [700, 'float4', 'number'],
  [701, 'float8', 'number'],
  [705, 'unknown', 'text'],
  [718, 'circle', 'other'],
  [774, 'macaddr8', 'other'],
  [790, 'money', 'other'],
  [829, 'macaddr', 'other'],
  [869, 'inet', 'other'],
  [1042, 'bpchar', 'text'],
  [1043, 'varchar', 'text'],
  [1082, 'date', 'date'],
  [1083, 'time', 'time'],
  [1114, 'timestamp', 'timestamp'],
  [1184, 'timestamptz', 'timestamp'],
  [1186, 'interval', 'interval'],
  [1266, 'timetz', 'time'],
  [1560, 'bit', 'other'],
  [1562, 'varbit', 'other'],
  [1700, 'numeric', 'decimal'],
  [2205, 'regclass', 'text'],
  [2206, 'regtype', 'text'],
  [2950, 'uuid', 'uuid'],
  [3614, 'tsvector', 'other'],
  [3615, 'tsquery', 'other'],
  [3802, 'jsonb', 'json'],
  [4072, 'jsonpath', 'other'],
];

/** Array OID → element OID. `box[]` (1020) is left out: its delimiter is `;`, so it stays text. */
const ARRAYS: [oid: number, element: number][] = [
  [1000, 16],
  [1001, 17],
  [1002, 18],
  [1003, 19],
  [1005, 21],
  [1007, 23],
  [1009, 25],
  [1014, 1042],
  [1015, 1043],
  [1016, 20],
  [1017, 600],
  [1021, 700],
  [1022, 701],
  [1028, 26],
  [1040, 829],
  [1041, 869],
  [1115, 1114],
  [1182, 1082],
  [1183, 1083],
  [1185, 1184],
  [1187, 1186],
  [1231, 1700],
  [1270, 1266],
  [1561, 1560],
  [1563, 1562],
  [143, 142],
  [199, 114],
  [651, 650],
  [791, 790],
  [2951, 2950],
  [3807, 3802],
];

const BUILTIN = new Map<number, PgType>();
for (const [oid, name, kind] of SCALARS) BUILTIN.set(oid, { oid, name, kind, base: name, element: null });
for (const [oid, elementOid] of ARRAYS) {
  const element = BUILTIN.get(elementOid);
  if (element) BUILTIN.set(oid, arrayType(oid, element));
}

export function builtinType(oid: number): PgType | undefined {
  return BUILTIN.get(oid);
}

export function arrayType(oid: number, element: PgType): PgType {
  return { oid, name: `${element.name}[]`, kind: 'array', base: 'array', element };
}

export function enumType(oid: number, name: string): PgType {
  return { oid, name, kind: 'enum', base: name, element: null };
}

/** A type the driver doesn't map: its values stay text, tagged `other`. */
export function otherType(oid: number, name: string): PgType {
  return { oid, name, kind: 'other', base: name, element: null };
}

/** A domain reads its values as its base type does, under its own name. */
export function domainType(oid: number, name: string, base: PgType): PgType {
  return { ...base, oid, name };
}
