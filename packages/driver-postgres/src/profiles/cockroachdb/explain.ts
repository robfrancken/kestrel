import {
  EXPLAIN_MAX_DEPTH,
  EXPLAIN_MAX_NODES,
  EXPLAIN_RAW_MAX_BYTES,
  suiteError,
  type CellValue,
  type ExplainNode,
  type ExplainPlan,
} from '@suite/contracts';
import { reportStatement, type DriverDescriptor } from '@suite/driver-api';
import { classify, tokenize } from '@suite/sql-tools';

// DriverDescriptor.explainPlan on CockroachDB (WP 5.6 plan §2.2, Task 4.3). EXPLAIN (VERBOSE) answers a text tree,
// one `info` row per line: header lines (`distribution: full`; with ANALYZE also `planning time` and `execution
// time`), an empty row, then `• node` lines whose properties follow as `│ key: value`, children under `├──` and
// `└──`. The text comes from the server, so none of it is trusted: numbers are checked, `extra` is built with
// Object.fromEntries (a `__proto__` key stays data), and the tree is read line by line, never by recursion. At most
// EXPLAIN_RAW_MAX_BYTES of it is kept, and no node is made past EXPLAIN_MAX_NODES or EXPLAIN_MAX_DEPTH: the plan is
// then marked `truncated`.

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

/** `text` cut to at most EXPLAIN_RAW_MAX_BYTES of UTF-8, at the end of a line where one fits; whether it was cut. */
function bounded(text: string): { text: string; cut: boolean } {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= EXPLAIN_RAW_MAX_BYTES) return { text, cut: false };
  let end = bytes.lastIndexOf(0x0a, EXPLAIN_RAW_MAX_BYTES);
  if (end <= 0) {
    // One line longer than the limit: cut before a character's first byte.
    end = EXPLAIN_RAW_MAX_BYTES;
    while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--;
  }
  return { text: new TextDecoder().decode(bytes.subarray(0, end)), cut: true };
}

/**
 * The plan in `text`, EXPLAIN's rows joined with newlines. Node ids are `n<pre-order index>`, from `n1`: the tree
 * prints each node before its children. Throws INTERNAL for text without a node.
 */
export function normalizeCockroach(text: string, analyzed: boolean): ExplainPlan {
  const kept = bounded(text);
  let truncated = kept.cut;
  const header = new Map<string, string>();
  const nodes: Parsed[] = [];
  let root: ExplainNode | null = null;
  // The nodes on the path to the line being read: at most EXPLAIN_MAX_DEPTH.
  const path: Parsed[] = [];
  // The bullet's column of a node that wasn't made: the lines indented past it are its own, and are skipped.
  let skipped: number | null = null;
  for (const line of kept.text.split('\n')) {
    const indent = DRAWING.exec(line)![0].length;
    const content = line.slice(indent).trimEnd();
    if (content === '' || (skipped !== null && indent > skipped)) continue;
    if (content.startsWith('• ')) {
      skipped = null;
      while (path.length > 0 && path.at(-1)!.bullet >= indent) path.pop();
      const parent = path.at(-1);
      // Past the contract's limits, or a second tree (CockroachDB prints one), the node isn't made.
      if (nodes.length === EXPLAIN_MAX_NODES || path.length === EXPLAIN_MAX_DEPTH || (!parent && root)) {
        truncated = true;
        skipped = indent;
        continue;
      }
      const parsed: Parsed = {
        node: blankNode(`n${nodes.length + 1}`, content.slice(2).trim()),
        bullet: indent,
        properties: [],
      };
      if (parent) parent.node.children.push(parsed.node);
      else root = parsed.node;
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
    let owner = path[0];
    for (let i = path.length - 1; i >= 0; i--)
      if (path[i]!.bullet < indent) {
        owner = path[i];
        break;
      }
    owner?.properties.push([key, value]);
  }
  if (!root) throw notAPlan();

  // Each node's fields replace its placeholder in place, so the parents' children arrays stay right.
  for (const parsed of nodes) Object.assign(parsed.node, toNode(parsed, analyzed));
  return {
    engine: 'cockroachdb',
    analyzed,
    root,
    planningMs: analyzed ? milliseconds(header.get('planning time')) : null,
    executionMs: analyzed ? milliseconds(header.get('execution time')) : null,
    raw: { format: 'text', text: kept.text },
    highlights: [],
    truncated,
  };
}

/** The statement explainPlan sends for `sql`. */
export const explainSql = (sql: string, analyze: boolean): string =>
  `EXPLAIN ${analyze ? 'ANALYZE ' : ''}(VERBOSE) ${sql}`;

/** The statement's first word, upper-cased: comments and spaces before it skipped. */
function firstWord(sql: string): string {
  const first = tokenize(sql, 'cockroachdb').find(
    (token) => token.type !== 'whitespace' && token.type !== 'comment',
  );
  return first?.text.toUpperCase() ?? '';
}

/**
 * Whether ANALYZE may run `sql`. The core runs it in a transaction it rolls back, which undoes only reads and writes:
 * CockroachDB commits a schema change at once (autocommit_before_ddl), and a setting or USE takes effect for the
 * session. REFRESH MATERIALIZED VIEW is a write to the classifier, but CockroachDB runs it as a schema change (review
 * of #445).
 */
function analysable(sql: string): boolean {
  const { kind } = classify(sql, 'cockroachdb');
  return (kind === 'read' || kind === 'write') && firstWord(sql) !== 'REFRESH';
}

export const explainCockroach: ExplainPlanFn = async (session, sql, opts) => {
  if (opts.analyze && !analysable(sql))
    throw suiteError(
      'UNSUPPORTED',
      'CockroachDB analyses only reads and writes: a schema change, a refresh or a setting takes effect at once, ' +
        'so it can’t be rolled back.',
    );
  const statement = explainSql(sql, opts.analyze);
  const encoder = new TextEncoder();
  const lines: string[] = [];
  // Rows past EXPLAIN_RAW_MAX_BYTES aren't kept; normalizeCockroach cuts the text to the limit and marks it.
  let bytes = 0;
  await reportStatement(
    opts,
    statement,
    () =>
      session.execute(statement, {
        signal: opts.signal,
        batchSize: 1000,
        onColumns: () => undefined,
        onRows(batch) {
          for (const row of batch) {
            if (bytes > EXPLAIN_RAW_MAX_BYTES) break;
            const line = cellText(row[0]);
            bytes += encoder.encode(line).length + 1;
            lines.push(line);
          }
          return Promise.resolve();
        },
      }),
    () => lines.length,
  );
  return normalizeCockroach(lines.join('\n'), opts.analyze);
};

/** One `info` cell's text: a string, or an empty line for anything else. */
const cellText = (cell: CellValue | undefined): string => (typeof cell === 'string' ? cell : '');
