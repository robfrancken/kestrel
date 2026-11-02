// ClickHouse type names as a tree (WP 5.5 plan §2.7): what `meta` lines name, read once per column so each value is
// converted by its own type. Names come from the server, so they are capped (depth 32, 64 KB), and a name that can't
// be read becomes `unknown`, whose values are shown as text: never a wrong value.

export type ChType =
  | { kind: 'int'; bits: number; name: string }
  | { kind: 'float'; name: string }
  | { kind: 'decimal'; name: string }
  | { kind: 'bool' }
  | { kind: 'string'; fixed: boolean }
  | { kind: 'uuid' }
  | { kind: 'date' }
  | { kind: 'datetime'; zone: string | null; name: string }
  | { kind: 'time' }
  | { kind: 'enum' }
  | { kind: 'ip' }
  | { kind: 'array'; of: ChType }
  | { kind: 'nullable'; of: ChType }
  | { kind: 'lowCardinality'; of: ChType }
  /** Tuple, Map, Nested, JSON, Object and the geo types: shown as JSON. */
  | { kind: 'json'; name: string; of: ChType[] }
  | { kind: 'variant'; name: string }
  | { kind: 'nothing' }
  /** A known type shown as text, such as AggregateFunction or an interval. */
  | { kind: 'other'; name: string }
  | { kind: 'unknown'; name: string };

const MAX_DEPTH = 32;
const MAX_LENGTH = 64 * 1024;

/** A parsed type expression: a name with arguments, a string or number literal, or a named tuple element. */
interface Node {
  name: string;
  args: Arg[];
}
type Arg = { node: Node } | { literal: string } | { field: string; node: Node };

const TOKEN = /\s*(`(?:[^`\\]|\\.)*`|'(?:[^'\\]|\\.)*'|-?\d+(?:\.\d+)?|[A-Za-z_][A-Za-z0-9_]*|[(),=])/y;

class Unreadable extends Error {}

function tokensOf(text: string): string[] {
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const at = TOKEN.lastIndex;
    const match = TOKEN.exec(text);
    if (match === null) {
      if (text.slice(at).trim() === '') break;
      throw new Unreadable();
    }
    tokens.push(match[1] ?? '');
  }
  return tokens;
}

const isWord = (token: string | undefined): token is string =>
  token !== undefined && /^[A-Za-z_`]/.test(token);

function parse(tokens: string[]): Node {
  let at = 0;
  const node = (depth: number): Node => {
    if (depth > MAX_DEPTH) throw new Unreadable();
    const name = tokens[at++];
    if (!isWord(name)) throw new Unreadable();
    const args: Arg[] = [];
    if (tokens[at] !== '(') return { name, args };
    at++;
    while (tokens[at] !== ')') {
      args.push(arg(depth + 1));
      if (tokens[at] === ',') at++;
      else if (tokens[at] !== ')') throw new Unreadable();
    }
    at++;
    return { name, args };
  };
  const arg = (depth: number): Arg => {
    const token = tokens[at];
    if (token === undefined) throw new Unreadable();
    if (!isWord(token)) {
      // A literal, or an Enum's `'a' = 1`.
      at++;
      if (tokens[at] === '=') at += 2;
      return { literal: token };
    }
    // `name Type` in a named tuple or Nested.
    if (isWord(tokens[at + 1])) {
      at++;
      return { field: token, node: node(depth) };
    }
    return { node: node(depth) };
  };
  const root = node(0);
  if (at !== tokens.length) throw new Unreadable();
  return root;
}

const INTS = /^U?Int(8|16|32|64|128|256)$/;
const FLOATS = new Set(['Float32', 'Float64', 'BFloat16']);
const DECIMALS = /^Decimal(32|64|128|256)?$/;
const JSONS = new Set([
  'Tuple',
  'Map',
  'Nested',
  'JSON',
  'Object',
  'Point',
  'Ring',
  'LineString',
  'MultiLineString',
  'Polygon',
  'MultiPolygon',
  'Geometry',
]);
const PLAIN: Readonly<Record<string, ChType>> = {
  Bool: { kind: 'bool' },
  String: { kind: 'string', fixed: false },
  UUID: { kind: 'uuid' },
  Date: { kind: 'date' },
  Date32: { kind: 'date' },
  Time: { kind: 'time' },
  Time64: { kind: 'time' },
  Enum8: { kind: 'enum' },
  Enum16: { kind: 'enum' },
  IPv4: { kind: 'ip' },
  IPv6: { kind: 'ip' },
  FixedString: { kind: 'string', fixed: true },
  Nothing: { kind: 'nothing' },
};

const inner = (node: Node, index = 0): Node => {
  const arg = node.args[index];
  if (arg === undefined || !('node' in arg) || 'field' in arg) throw new Unreadable();
  return arg.node;
};
const zoneOf = (arg: Arg | undefined): string | null =>
  arg !== undefined && 'literal' in arg && arg.literal.startsWith("'") ? arg.literal.slice(1, -1) : null;

/** A node written back as ClickHouse writes type names. */
function write(node: Node): string {
  if (node.args.length === 0) return node.name;
  const args = node.args.map((arg) =>
    'field' in arg ? `${arg.field} ${write(arg.node)}` : 'node' in arg ? write(arg.node) : arg.literal,
  );
  return `${node.name}(${args.join(', ')})`;
}

function typeOf(node: Node): ChType {
  const { name } = node;
  const text = write(node);
  const int = INTS.exec(name);
  if (int) return { kind: 'int', bits: Number(int[1]), name };
  if (FLOATS.has(name)) return { kind: 'float', name };
  if (DECIMALS.test(name)) return { kind: 'decimal', name: text };
  if (name === 'DateTime') return { kind: 'datetime', zone: zoneOf(node.args[0]), name: text };
  if (name === 'DateTime64') return { kind: 'datetime', zone: zoneOf(node.args[1]), name: text };
  if (name === 'Nullable') return { kind: 'nullable', of: typeOf(inner(node)) };
  if (name === 'LowCardinality') return { kind: 'lowCardinality', of: typeOf(inner(node)) };
  if (name === 'Array') return { kind: 'array', of: typeOf(inner(node)) };
  if (name === 'SimpleAggregateFunction') return typeOf(inner(node, 1));
  if (JSONS.has(name))
    return {
      kind: 'json',
      name: text,
      of: node.args.flatMap((arg) => ('node' in arg ? [typeOf(arg.node)] : [])),
    };
  if (name === 'Variant' || name === 'Dynamic') return { kind: 'variant', name: text };
  const plain = PLAIN[name];
  if (plain !== undefined) return plain;
  if (name === 'AggregateFunction' || name.startsWith('Interval')) return { kind: 'other', name: text };
  return { kind: 'unknown', name: text };
}

export function parseType(name: string): ChType {
  if (name.length > MAX_LENGTH) return { kind: 'unknown', name: name.slice(0, 256) };
  try {
    return typeOf(parse(tokensOf(name)));
  } catch (error) {
    if (!(error instanceof Unreadable)) throw error;
    // JSON(max_dynamic_paths = 10, a.b UInt32) and the like: still JSON, whatever its arguments say.
    const leading = /^[A-Za-z]+/.exec(name)?.[0] ?? '';
    return JSONS.has(leading) ? { kind: 'json', name, of: [] } : { kind: 'unknown', name };
  }
}

/** The type values come as: Nullable and LowCardinality unwrapped. */
export function baseOf(type: ChType): ChType {
  return type.kind === 'nullable' || type.kind === 'lowCardinality' ? baseOf(type.of) : type;
}

/** Whether the type takes NULL, under any LowCardinality. */
export function isNullable(type: ChType): boolean {
  if (type.kind === 'lowCardinality') return isNullable(type.of);
  return type.kind === 'nullable';
}
