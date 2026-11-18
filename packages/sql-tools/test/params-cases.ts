import type { ParameterStyle } from '@suite/contracts';

import type { SqlDialect } from '../src/types';

// The findParameters corpus (WP 5.13, PARAM-1): what each dialect reads as a query parameter, and what it must not.
// `found` lists [text, key, style] in text order; params.test.ts also checks every result's offsets against the SQL.

export interface ParamCase {
  name: string;
  dialect: SqlDialect;
  sql: string;
  /** The enabled styles; all four when absent. */
  styles?: ParameterStyle[];
  found: [text: string, key: string, style: ParameterStyle][];
}

const c = 'colonName';
const d = 'dollarNumber';
const q = 'questionMark';
const b = 'dollarBrace';

const postgres: Omit<ParamCase, 'dialect'>[] = [
  { name: 'a name after a cast', sql: 'SELECT a::int, :id', found: [[':id', 'id', c]] },
  { name: 'casts alone', sql: 'SELECT x::text, y::int[] FROM t', found: [] },
  { name: 'a cast with spaces', sql: 'SELECT x :: int', found: [] },
  { name: 'colons in strings', sql: "SELECT '10:30', ':x'", found: [] },
  { name: 'a colon in a quoted name', sql: 'SELECT "a:b", "?" FROM t', found: [] },
  { name: 'a line comment', sql: 'SELECT 1 -- :id $1 ? ${x}', found: [] },
  { name: 'a block comment', sql: 'SELECT /* :id $1 ? */ 1', found: [] },
  { name: 'a nested block comment', sql: 'SELECT /* a /* :x */ :y */ 1', found: [] },
  { name: 'an escape string', sql: "SELECT E'it\\'s :x ?'", found: [] },
  {
    name: 'a dollar-quoted function body',
    sql: 'CREATE FUNCTION f(int) RETURNS int AS $$ SELECT $1 + 1 $$ LANGUAGE sql',
    found: [],
  },
  { name: 'a tagged dollar quote', sql: 'SELECT $tag$ :y ? $1 $tag$', found: [] },
  { name: 'array slices', sql: 'SELECT arr[lo:hi], arr[:n], arr[2:] FROM t', found: [] },
  {
    name: 'a slice, then a parameter',
    sql: 'SELECT arr[1:2] FROM t WHERE id = :id',
    found: [[':id', 'id', c]],
  },
  { name: 'a colon right after a name', sql: 'SELECT a:b FROM t', found: [] },
  { name: 'a colon right after a parenthesis', sql: 'SELECT (a):b', found: [] },
  {
    name: 'a colon right after a keyword',
    sql: 'SELECT CASE WHEN x THEN:val END',
    found: [[':val', 'val', c]],
  },
  {
    name: 'numbered parameters, one repeated',
    sql: 'SELECT * FROM t WHERE a = $1 AND b = $2 OR c = $1',
    found: [
      ['$1', '1', d],
      ['$2', '2', d],
      ['$1', '1', d],
    ],
  },
  { name: '$0 is not a parameter', sql: 'SELECT $0', found: [] },
  { name: 'a leading zero is not a key', sql: 'SELECT $01', found: [] },
  { name: 'five digits are too many', sql: 'SELECT $10000', found: [] },
  { name: 'the jsonb ? operator', sql: "SELECT * FROM t WHERE data ? 'k'", found: [] },
  { name: 'the jsonb ?| operator', sql: "SELECT * FROM t WHERE data ?| array['a', 'b']", found: [] },
  { name: 'the jsonb ?& operator', sql: "SELECT * FROM t WHERE data ?& '{a,b}'", found: [] },
  { name: 'the jsonb ? after a parenthesis', sql: "SELECT * FROM t WHERE (data -> 'x') ? 'k'", found: [] },
  { name: 'the jsonb ? before a column', sql: 'SELECT * FROM t WHERE data ? key_col', found: [] },
  { name: 'a placeholder after =', sql: 'SELECT * FROM t WHERE id = ?', found: [['?', '1', q]] },
  { name: 'a placeholder after ILIKE', sql: 'SELECT * FROM t WHERE name ILIKE ?', found: [['?', '1', q]] },
  {
    name: 'a placeholder in FETCH FIRST',
    sql: 'SELECT * FROM t FETCH FIRST ? ROWS ONLY',
    found: [['?', '1', q]],
  },
  {
    name: 'a placeholder in FETCH NEXT … ROW',
    sql: 'SELECT * FROM t FETCH NEXT ? ROW ONLY',
    found: [['?', '1', q]],
  },
  {
    name: 'placeholders in LIMIT and OFFSET',
    sql: 'SELECT * FROM t LIMIT ? OFFSET ?',
    found: [
      ['?', '1', q],
      ['?', '2', q],
    ],
  },
  { name: 'a placeholder before ||', sql: "SELECT ?||'x'", found: [['?', '1', q]] },
  {
    name: 'a placeholder beside the operator',
    sql: "SELECT * FROM t WHERE id = ? AND data ? 'k'",
    found: [['?', '1', q]],
  },
  {
    name: 'an IN list',
    sql: 'SELECT * FROM t WHERE id IN (?, ?, ?)',
    found: [
      ['?', '1', q],
      ['?', '2', q],
      ['?', '3', q],
    ],
  },
  {
    name: 'numbered question marks',
    sql: 'SELECT * FROM t WHERE a = ?2 AND b = ?1',
    found: [
      ['?2', '2', q],
      ['?1', '1', q],
    ],
  },
  {
    name: 'bare question marks count around a numbered one',
    sql: 'SELECT ?, ?5, ?',
    found: [
      ['?', '1', q],
      ['?5', '5', q],
      ['?', '2', q],
    ],
  },
  { name: 'the @ operator', sql: 'SELECT @x, @ -5', found: [] },
  { name: 'a dollar before a name', sql: 'SELECT $name', found: [] },
  { name: 'a dollar brace', sql: 'SELECT * FROM t WHERE id = ${id}', found: [['${id}', 'id', b]] },
  { name: 'a dollar brace in a string', sql: "SELECT '${id}'", found: [] },
  { name: 'a dollar brace with spaces', sql: 'SELECT ${ id }', found: [] },
  { name: 'a dollar brace around a keyword', sql: 'SELECT ${limit}', found: [['${limit}', 'limit', b]] },
  { name: 'a name that is a keyword', sql: 'SELECT :from', found: [[':from', 'from', c]] },
  { name: 'a name in another script', sql: 'SELECT :café', found: [[':café', 'café', c]] },
  { name: 'a name too long', sql: `SELECT :${'a'.repeat(65)}`, found: [] },
  {
    name: 'the longest name',
    sql: `SELECT :${'a'.repeat(64)}`,
    found: [[`:${'a'.repeat(64)}`, 'a'.repeat(64), c]],
  },
  { name: 'a name with a dollar', sql: 'SELECT :a$b', found: [] },
  { name: "psql's quoted variable", sql: "SELECT :'var'", found: [] },
  { name: 'a name, then a cast', sql: 'SELECT :id::int', found: [[':id', 'id', c]] },
  { name: 'a number, then a cast', sql: 'SELECT $1::int', found: [['$1', '1', d]] },
  {
    name: 'every style',
    sql: 'SELECT :a, $1, ?, ${b}',
    found: [
      [':a', 'a', c],
      ['$1', '1', d],
      ['?', '1', q],
      ['${b}', 'b', b],
    ],
  },
  {
    name: 'question marks count across statements',
    sql: 'SELECT ?; SELECT ?',
    found: [
      ['?', '1', q],
      ['?', '2', q],
    ],
  },
];

const mysql: Omit<ParamCase, 'dialect'>[] = [
  { name: 'a name', sql: 'SELECT * FROM t WHERE id = :id', found: [[':id', 'id', c]] },
  { name: 'a label', sql: 'lbl: LOOP SELECT 1; END LOOP lbl', found: [] },
  { name: 'a label without a space', sql: 'lbl:LOOP SELECT 1; END LOOP lbl', found: [] },
  { name: 'an assignment', sql: 'SET @x := 1', found: [] },
  { name: 'user and system variables', sql: 'SELECT @x, @@version, @`q`', found: [] },
  {
    name: 'question marks',
    sql: 'SELECT * FROM t WHERE a = ? AND b = ?',
    found: [
      ['?', '1', q],
      ['?', '2', q],
    ],
  },
  { name: 'no question-mark operator', sql: "SELECT data ? 'k'", found: [['?', '1', q]] },
  { name: 'a dollar number', sql: 'SELECT * FROM t WHERE x = $1', found: [['$1', '1', d]] },
  { name: 'a dollar decimal', sql: 'SELECT $1.5', found: [] },
  { name: 'a hash comment', sql: 'SELECT 1 # :id ?', found: [] },
  { name: 'a dash comment', sql: 'SELECT 1 -- :id ?', found: [] },
  { name: 'two dashes without a space', sql: 'SELECT 1 --:id', found: [[':id', 'id', c]] },
  { name: 'backtick names', sql: 'SELECT `a:b`, `?` FROM t', found: [] },
  { name: 'double-quoted strings', sql: 'SELECT ":x", \'?\'', found: [] },
  { name: 'a backslash escape', sql: "SELECT 'it\\'s :x ?'", found: [] },
  { name: 'an executable comment is code', sql: 'SELECT /*!50003 :id */ 1', found: [[':id', 'id', c]] },
  { name: 'a dollar brace', sql: 'SELECT * FROM t WHERE x = ${x}', found: [['${x}', 'x', b]] },
  { name: 'a name starting with a dollar', sql: 'SELECT $foo', found: [] },
  {
    name: 'LIMIT with two placeholders',
    sql: 'SELECT * FROM t LIMIT ?, ?',
    found: [
      ['?', '1', q],
      ['?', '2', q],
    ],
  },
  { name: 'a time literal', sql: "SELECT TIME '10:30:00'", found: [] },
  {
    name: 'names in VALUES',
    sql: 'INSERT INTO t (a, b) VALUES (:a, :b)',
    found: [
      [':a', 'a', c],
      [':b', 'b', c],
    ],
  },
];

const mariadb: Omit<ParamCase, 'dialect'>[] = [
  { name: 'a name', sql: 'SELECT * FROM t WHERE id = :id', found: [[':id', 'id', c]] },
  { name: 'a question mark', sql: 'DELETE FROM t WHERE id = ?', found: [['?', '1', q]] },
  { name: 'a user variable', sql: 'SELECT @x', found: [] },
  { name: 'a label', sql: 'lbl:LOOP SELECT 1; END LOOP lbl', found: [] },
  { name: 'an executable comment is code', sql: 'SELECT /*M!100100 :x */ 1', found: [[':x', 'x', c]] },
  { name: 'a hash comment', sql: 'SELECT 1 # $1', found: [] },
  { name: 'a dollar number', sql: 'SELECT $2', found: [['$2', '2', d]] },
  { name: 'a dollar brace', sql: 'SELECT ${a}', found: [['${a}', 'a', b]] },
  { name: 'a placeholder assigned', sql: 'SET @a := ?', found: [['?', '1', q]] },
  { name: 'strings', sql: 'SELECT \'?\', ":x"', found: [] },
  {
    name: 'a bare and a numbered question mark',
    sql: 'INSERT INTO t VALUES (?, ?3)',
    found: [
      ['?', '1', q],
      ['?3', '3', q],
    ],
  },
];

const sqlite: Omit<ParamCase, 'dialect'>[] = [
  { name: 'a colon name', sql: 'SELECT * FROM t WHERE id = :id', found: [[':id', 'id', c]] },
  { name: 'an at name', sql: 'SELECT @name', found: [['@name', 'name', c]] },
  { name: 'a dollar name', sql: 'SELECT $name', found: [['$name', 'name', c]] },
  { name: 'a numbered question mark', sql: 'SELECT ?3', found: [['?3', '3', q]] },
  {
    name: 'bare and numbered question marks',
    sql: 'INSERT INTO t VALUES (?, ?, ?3)',
    found: [
      ['?', '1', q],
      ['?', '2', q],
      ['?3', '3', q],
    ],
  },
  { name: 'bracket names', sql: 'SELECT [a:b], [?] FROM t', found: [] },
  { name: 'a dollar number', sql: 'SELECT $1', found: [['$1', '1', d]] },
  { name: 'a dollar brace', sql: 'SELECT ${x}', found: [['${x}', 'x', b]] },
  { name: 'strings', sql: "SELECT ':id', '?'", found: [] },
  { name: 'a double-quoted name', sql: 'SELECT ":id"', found: [] },
  { name: 'a backtick name', sql: 'SELECT `?`', found: [] },
  { name: 'a line comment', sql: 'SELECT 1 -- :id', found: [] },
  { name: 'a block comment', sql: 'SELECT /* @a $b ? */ 1', found: [] },
  {
    name: 'a trigger body',
    sql: 'CREATE TRIGGER tr AFTER INSERT ON t BEGIN UPDATE u SET n = :n; END',
    found: [[':n', 'n', c]],
  },
  { name: '?0 is not a parameter', sql: 'SELECT ?0', found: [] },
  { name: 'a leading zero is not a key', sql: 'SELECT ?01', found: [] },
  { name: 'an @ alone', sql: 'SELECT @ 1', found: [] },
  { name: 'a colon before a number', sql: 'SELECT :1', found: [] },
  { name: 'a name in another script', sql: 'SELECT :ñame', found: [[':ñame', 'ñame', c]] },
  {
    name: 'a repeated name',
    sql: 'SELECT :a, :a',
    found: [
      [':a', 'a', c],
      [':a', 'a', c],
    ],
  },
];

const generic: Omit<ParamCase, 'dialect'>[] = [
  { name: 'a colon name', sql: 'SELECT :id', found: [[':id', 'id', c]] },
  { name: 'an at name', sql: 'SELECT @id', found: [['@id', 'id', c]] },
  { name: 'a dollar name', sql: 'SELECT $id', found: [['$id', 'id', c]] },
  { name: 'a question mark', sql: 'SELECT ?', found: [['?', '1', q]] },
  { name: 'a dollar number', sql: 'SELECT $1', found: [['$1', '1', d]] },
  { name: 'a dollar brace', sql: 'SELECT ${x}', found: [['${x}', 'x', b]] },
  { name: 'a cast', sql: 'SELECT a::int', found: [] },
  { name: 'a string', sql: "SELECT '?', ':a'", found: [] },
  { name: 'a quoted name', sql: 'SELECT "x:y"', found: [] },
  { name: 'no question-mark operator', sql: "SELECT x ? 'k'", found: [['?', '1', q]] },
];

// ClickHouse (WP 5.5 PR 2): `{name:Type}` is the server's own substitution, `?` between operands the ternary operator,
// whose `:` is never a parameter, and `$x` a name.
const clickhouse: Omit<ParamCase, 'dialect'>[] = [
  { name: 'a substitution', sql: 'SELECT * FROM t WHERE id = {id:UInt32}', found: [] },
  { name: 'a substitution with spaces', sql: 'SELECT { id : Nullable(UInt32) }', found: [] },
  {
    name: "a '}' in a substitution's type, then a parameter",
    sql: "SELECT {x:Enum8('}' = 1)}, :y",
    found: [[':y', 'y', c]],
  },
  { name: 'a substitution, then ?', sql: 'SELECT {x:UInt8}, ?', found: [['?', '1', q]] },
  { name: 'a ternary, then ?', sql: 'SELECT a ? 1 : 2, ?', found: [['?', '1', q]] },
  { name: 'a ternary with a glued colon', sql: 'SELECT a ? b :c', found: [] },
  { name: 'nested ternaries, then a name', sql: 'SELECT a ? (b ? 1 : 2) : 3, :x', found: [[':x', 'x', c]] },
  { name: 'a ternary in parentheses', sql: 'SELECT (a ? b :c), :d', found: [[':d', 'd', c]] },
  {
    name: 'placeholders after operators',
    sql: 'SELECT * FROM t WHERE a = ? AND b = ?',
    found: [
      ['?', '1', q],
      ['?', '2', q],
    ],
  },
  { name: 'a cast, then a name', sql: 'SELECT x::UInt8, :n', found: [[':n', 'n', c]] },
  { name: 'a name', sql: 'SELECT * FROM t WHERE a = :name', found: [[':name', 'name', c]] },
  { name: 'dollar names', sql: 'SELECT $x, a$b, $1 FROM t', found: [] },
  { name: 'quotes and heredocs', sql: "SELECT '?', ‘:x’, “?”, `:y`, $$:z ?$$", found: [] },
  { name: 'comments', sql: 'SELECT 1 // :x ?\n# :y\n', found: [] },
];

const switches: ParamCase[] = [
  {
    name: 'question marks off',
    dialect: 'postgres',
    sql: 'SELECT ?, $1',
    styles: [c, d, b],
    found: [['$1', '1', d]],
  },
  {
    name: 'question marks alone',
    dialect: 'postgres',
    sql: 'SELECT :a, ?, $1, ?',
    styles: [q],
    found: [
      ['?', '1', q],
      ['?', '2', q],
    ],
  },
  {
    name: 'names alone, every spelling',
    dialect: 'sqlite',
    sql: 'SELECT :a, @b, $c, ?, $1, ${d}',
    styles: [c],
    found: [
      [':a', 'a', c],
      ['@b', 'b', c],
      ['$c', 'c', c],
    ],
  },
  {
    name: 'dollar numbers alone',
    dialect: 'postgres',
    sql: 'SELECT $1, ?, :a',
    styles: [d],
    found: [['$1', '1', d]],
  },
  {
    name: 'dollar braces alone',
    dialect: 'mysql',
    sql: 'SELECT ${a}, :b, ?',
    styles: [b],
    found: [['${a}', 'a', b]],
  },
  { name: 'no styles', dialect: 'generic', sql: 'SELECT :a, ?, $1, ${b}', styles: [], found: [] },
];

const inDialect = (dialect: SqlDialect, cases: Omit<ParamCase, 'dialect'>[]): ParamCase[] =>
  cases.map((one) => ({ ...one, dialect }));

export const PARAM_CASES: ParamCase[] = [
  ...inDialect('postgres', postgres),
  ...inDialect('mysql', mysql),
  ...inDialect('mariadb', mariadb),
  ...inDialect('sqlite', sqlite),
  ...inDialect('generic', generic),
  ...inDialect('clickhouse', clickhouse),
  ...switches,
];
