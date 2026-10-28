import { suiteError, type CellValue, type ExplainNode, type ExplainPlan } from '@suite/contracts';
import { reportStatement, type DriverDescriptor } from '@suite/driver-api';
import { classify } from '@suite/sql-tools';

// DriverDescriptor.explainPlan on CockroachDB (WP 5.6 plan §2.2, Task 4.3). EXPLAIN (VERBOSE) answers a text tree,
// one `info` row per line: header lines (`distribution: full`; with ANALYZE also `planning time` and `execution
// time`), an empty row, then `• node` lines whose properties follow as `│ key: value`, children under `├──` and
// `└──`. The text comes from the server, so none of it is trusted: numbers are checked, `extra` is built with
// Object.fromEntries (a `__proto__` key stays data), and the tree is read line by line, never by recursion.

type ExplainPlanFn = NonNullable<DriverDescriptor['explainPlan']>;

/** Properties that become ExplainNode fields, so `extra` doesn't repeat them. */
const MAPPED = new Set(['table', 'estimated row count', 'actual row count', 'execution time']);

/** What `detail` shows: the first of these the node has. */
const DETAIL_KEYS = ['filter', 'equality', 'spans', 'order', 'group by'];

// Never quotes the server's text: a plan holds the statement's literals.
const notAPlan = () =>
  suiteError('INTERNAL', 'CockroachDB answered EXPLAIN with something that is not a plan');

/** The tree's drawing characters and the spaces around them. */
const DRAWING = /^[\s│├└─]*/;

/** A row count, with or without thousands separators: `12,385`, `10 (missing stats)`. */
function rows(value: string | undefined): number | null {
  const match = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:\s|$)/.exec(value ?? '');
  return match ? Number(match[1]!.replace(/,/g, '')) : null;
}

const UNITS: Record<string, number> = { ns: 1e-6, µs: 1e-3, μs: 1e-3, us: 1e-3, ms: 1, s: 1000 };

/** A duration in milliseconds: `250µs`, `1.2ms`, `1.5s`. */
function milliseconds(value: string | undefined): number | null {
  const match = /^(\d+(?:\.\d+)?)\s*(ns|µs|μs|us|ms|s)$/.exec(value?.trim() ?? '');
  return match ? Number(match[1]) * UNITS[match[2]!]! : null;
}

/** A node of type `type` that knows nothing else yet. */
const blankNode = (id: string, type: string): ExplainNode => ({
  id,
  type,
  relation: null,
  detail: null,
  estimatedRows: null,
  actualRows: null,
  loops: null,
  startupCost: null,
  totalCost: null,
  actualTimeMs: null,
  buffers: null,
  spilled: null,
  fullScan: false,
  extra: {},
  children: [],
});

interface Parsed {
  node: ExplainNode;
  /** The column of its `•`. */
  bullet: number;
  properties: [key: string, value: string | true][];
}

function toNode(parsed: Parsed, analyzed: boolean): ExplainNode {
  const properties = new Map(parsed.properties);
  const text = (key: string) => {
    const value = properties.get(key);
    return typeof value === 'string' ? value : undefined;
  };
  const table = text('table');
  return {
    ...parsed.node,
    // `table: rides@rides_pkey`: the table, then the index.
    relation: table
      ? { connectionId: '', database: null, schema: null, name: table.split('@')[0]!, kind: 'table' }
      : null,
    detail: DETAIL_KEYS.map(text).find((value) => value !== undefined) ?? null,
    estimatedRows: rows(text('estimated row count')),
    actualRows: analyzed ? rows(text('actual row count')) : null,
    actualTimeMs: analyzed ? milliseconds(text('execution time')) : null,
    fullScan: text('spans')?.startsWith('FULL SCAN') ?? false,
    extra: Object.fromEntries(parsed.properties.filter(([key]) => !MAPPED.has(key))),
  };
}

/**
 * The plan in `text`, EXPLAIN's rows joined with newlines. Node ids are `n<pre-order index>`, from `n1`: the tree
 * prints each node before its children. Throws INTERNAL for text without a node.
 */
export function normalizeCockroach(text: string, analyzed: boolean): ExplainPlan {
  const header = new Map<string, string>();
  const nodes: Parsed[] = [];
  const roots: ExplainNode[] = [];
  // The nodes on the path to the line being read.
  const path: Parsed[] = [];
  for (const line of text.split('\n')) {
    const indent = DRAWING.exec(line)![0].length;
    const content = line.slice(indent).trimEnd();
    if (content === '') continue;
    if (content.startsWith('• ')) {
      const parsed: Parsed = {
        node: blankNode(`n${nodes.length + 1}`, content.slice(2).trim()),
        bullet: indent,
        properties: [],
      };
      while (path.length > 0 && path.at(-1)!.bullet >= indent) path.pop();
      const parent = path.at(-1);
      if (parent) parent.node.children.push(parsed.node);
      else roots.push(parsed.node);
      path.push(parsed);
      nodes.push(parsed);
      continue;
    }
    const colon = content.indexOf(': ');
    const [key, value] =
      colon === -1 ? [content, true as const] : [content.slice(0, colon), content.slice(colon + 2)];
    // Before the first node, a header line; after, a property of the node it is indented under.
    if (nodes.length === 0) {
      if (typeof value === 'string') header.set(key, value);
      continue;
    }
    const owner = [...path].reverse().find((parsed) => parsed.bullet < indent) ?? path[0];
    owner?.properties.push([key, value]);
  }
  if (nodes.length === 0) throw notAPlan();

  // Each node's fields replace its placeholder in place, so the parents' children arrays stay right.
  for (const parsed of nodes) Object.assign(parsed.node, toNode(parsed, analyzed));
  // CockroachDB prints one tree; should it print several, they hang under one node.
  const root = roots.length === 1 ? roots[0]! : { ...blankNode('n0', 'plan'), children: roots };
  return {
    engine: 'cockroachdb',
    analyzed,
    root,
    planningMs: analyzed ? milliseconds(header.get('planning time')) : null,
    executionMs: analyzed ? milliseconds(header.get('execution time')) : null,
    raw: { format: 'text', text },
    highlights: [],
    truncated: false,
  };
}

/** The statement explainPlan sends for `sql`. */
export const explainSql = (sql: string, analyze: boolean): string =>
  `EXPLAIN ${analyze ? 'ANALYZE ' : ''}(VERBOSE) ${sql}`;

/**
 * The core runs ANALYZE in a transaction it rolls back, but CockroachDB commits a schema change at once
 * (autocommit_before_ddl): a statement the classifier calls `ddl` or `unknown` is refused before anything is sent.
 */
export const explainCockroach: ExplainPlanFn = async (session, sql, opts) => {
  const { kind } = classify(sql, 'cockroachdb');
  if (opts.analyze && (kind === 'ddl' || kind === 'unknown'))
    throw suiteError(
      'UNSUPPORTED',
      'CockroachDB commits schema changes at once, so they can’t be analysed and rolled back.',
    );
  const statement = explainSql(sql, opts.analyze);
  const lines: string[] = [];
  await reportStatement(
    opts,
    statement,
    () =>
      session.execute(statement, {
        signal: opts.signal,
        batchSize: 1000,
        onColumns: () => undefined,
        onRows(batch) {
          for (const row of batch) lines.push(cellText(row[0]));
          return Promise.resolve();
        },
      }),
    () => lines.length,
  );
  return normalizeCockroach(lines.join('\n'), opts.analyze);
};

/** One `info` cell's text: a string, or an empty line for anything else. */
const cellText = (cell: CellValue | undefined): string => (typeof cell === 'string' ? cell : '');
