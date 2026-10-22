import {
  suiteError,
  type ExplainNode,
  type ExplainPlan,
  type ObjectRef,
  type SchemaNode,
} from '@suite/contracts';

// DuckDB's EXPLAIN (FORMAT JSON) into ExplainPlan (WP 5.4 plan §2.10). A plan is a list of operator trees
// (`name`, `extra_info`, `children`); an analysed one is the query's profile, whose EXPLAIN_ANALYZE operator wraps the
// statement's tree, each operator with its own `operator_cardinality` and `operator_timing` in seconds. A node's time
// here is inclusive, its own and its children's, in ms. DuckDB reports no costs, loops or buffers. Trees are walked
// with a stack, never by recursion. The driver returns the whole tree; the core cuts it and adds the highlights.

/** The table or view behind a scan's `Table` (`database.schema.name`), or null. */
export type RelationOf = (table: string) => ObjectRef | null;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Operator = { [key: string]: Json };

// Never quotes the text: a plan holds the statement's names and literals.
const notAPlan = () => suiteError('INTERNAL', 'DuckDB answered EXPLAIN with something that is not a plan');

const isObject = (value: Json | undefined): value is Operator =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** An operator's children, checked. */
function childrenOf(operator: Operator): Operator[] {
  const children = operator['children'] ?? [];
  if (!Array.isArray(children) || !children.every(isObject)) throw notAPlan();
  return children;
}

/** The operators the plan starts from: the list's trees, or, analysed, what EXPLAIN_ANALYZE wraps. */
function topOperators(parsed: Json): Operator[] {
  if (Array.isArray(parsed)) {
    if (!parsed.every(isObject)) throw notAPlan();
    return parsed;
  }
  if (!isObject(parsed)) throw notAPlan();
  return childrenOf(parsed).flatMap((child) =>
    nameOf(child) === 'EXPLAIN_ANALYZE' ? childrenOf(child) : [child],
  );
}

const nameOf = (operator: Operator): string => {
  const name = operator['name'] ?? operator['operator_name'] ?? operator['operator_type'];
  return typeof name === 'string' ? name.trim() : 'UNKNOWN';
};

const numberOf = (value: Json | undefined): number | null => {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
};

/** extra_info's values as ExplainNode.extra takes them: lists joined, objects as JSON. */
function extraValue(value: Json): string | number | boolean | null {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value) && value.every((v) => typeof v !== 'object' || v === null))
    return value.join(', ');
  return JSON.stringify(value);
}

/** The keys a node shows as its own fields, out of `extra`. */
const SHOWN = new Set(['Table', 'Estimated Cardinality']);
/** The extra_info entry a node's one-line detail comes from, first found. */
const DETAIL_KEYS = ['Conditions', 'Filters', 'Expression'];

/** A full read of a table: a sequential scan, a table function's scan, or a file reader. */
const isFullScan = (type: string): boolean =>
  type === 'SEQ_SCAN' || type === 'TABLE_SCAN' || type.startsWith('READ_');

function toNode(operator: Operator, analyzed: boolean, relationOf: RelationOf): ExplainNode {
  const type = nameOf(operator);
  const info = isObject(operator['extra_info']) ? operator['extra_info'] : {};
  const extra: ExplainNode['extra'] = {};
  for (const [key, value] of Object.entries(info)) if (!SHOWN.has(key)) extra[key] = extraValue(value);
  const detailKey = DETAIL_KEYS.find((key) => extra[key] !== undefined && extra[key] !== null);
  const table = info['Table'];
  return {
    id: '',
    type,
    relation: typeof table === 'string' ? relationOf(table) : null,
    detail: detailKey === undefined ? null : String(extra[detailKey]),
    estimatedRows: numberOf(info['Estimated Cardinality']),
    actualRows: analyzed ? numberOf(operator['operator_cardinality']) : null,
    loops: null,
    startupCost: null,
    totalCost: null,
    actualTimeMs: analyzed ? (numberOf(operator['operator_timing']) ?? 0) * 1000 : null,
    buffers: null,
    spilled: null,
    fullScan: isFullScan(type),
    extra,
    children: [],
  };
}

const syntheticRoot = (analyzed: boolean): ExplainNode => ({
  id: '',
  type: 'QUERY',
  relation: null,
  detail: null,
  estimatedRows: null,
  actualRows: null,
  loops: null,
  startupCost: null,
  totalCost: null,
  actualTimeMs: analyzed ? 0 : null,
  buffers: null,
  spilled: null,
  fullScan: false,
  extra: {},
  children: [],
});

export function normalizeDuckdb(json: string, analyzed: boolean, relationOf: RelationOf): ExplainPlan {
  let parsed: Json;
  try {
    parsed = JSON.parse(json) as Json;
  } catch {
    throw notAPlan();
  }
  const tops = topOperators(parsed);
  // Pre-order with a stack: each node is listed before its children, so walking the list backwards sums the times.
  const order: ExplainNode[] = [];
  const build = (operators: Operator[], parent: ExplainNode | null): ExplainNode[] =>
    operators.map((operator) => {
      const node = toNode(operator, analyzed, relationOf);
      parent?.children.push(node);
      return node;
    });
  const root = tops.length === 1 ? build(tops, null)[0]! : syntheticRoot(analyzed);
  const stack: [ExplainNode, Operator[]][] = [[root, tops.length === 1 ? childrenOf(tops[0]!) : tops]];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [node, operators] = next;
    order.push(node);
    const children = build(operators, node);
    for (let i = children.length - 1; i >= 0; i--) stack.push([children[i]!, childrenOf(operators[i]!)]);
  }
  order.forEach((node, index) => {
    node.id = `n${index + 1}`;
  });
  if (analyzed)
    for (let i = order.length - 1; i >= 0; i--) {
      const node = order[i]!;
      node.actualTimeMs = node.children.reduce(
        (sum, child) => sum + (child.actualTimeMs ?? 0),
        node.actualTimeMs ?? 0,
      );
    }
  const latency = isObject(parsed) ? numberOf(parsed['latency']) : null;
  return {
    engine: 'duckdb',
    analyzed,
    root,
    planningMs: null,
    executionMs: analyzed && latency !== null ? latency * 1000 : null,
    raw: { format: 'json', text: json },
    highlights: [],
    truncated: false,
  };
}

/** A RelationOf over the introspector's tables and views: `database.schema.name` as DuckDB writes it in a plan. */
export function relationLookup(objects: readonly Pick<SchemaNode, 'ref'>[]): RelationOf {
  const byName = new Map<string, ObjectRef>();
  for (const { ref } of objects) byName.set(`${ref.database ?? ''}.${ref.schema ?? ''}.${ref.name}`, ref);
  return (table) => byName.get(table) ?? null;
}
