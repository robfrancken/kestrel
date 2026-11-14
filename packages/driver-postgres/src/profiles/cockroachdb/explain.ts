import { suiteError, type ExplainNode, type ExplainPlan } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';
import { classify, tokenize } from '@suite/sql-tools';

import {
  planText,
  property,
  readTextTree,
  type PlanLine,
  type TextNode,
} from '#driver-postgres/explain/text-tree';

// DriverDescriptor.explainPlan on CockroachDB (WP 5.6 plan §2.2, Task 4.3). EXPLAIN (VERBOSE) answers a text tree,
// one `info` row per line: header lines (`distribution: full`; with ANALYZE also `planning time` and `execution
// time`), an empty row, then `• node` lines whose properties follow as `│ key: value`, children under `├──` and
// `└──`. The text comes from the server, so none of it is trusted: numbers are checked, `extra` is built with
// Object.fromEntries (a `__proto__` key stays data), and readTextTree bounds the text and the tree.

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

function toNode(parsed: TextNode, analyzed: boolean): ExplainNode {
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

/** One row of CockroachDB's tree: a `• node`, or a property indented under one. */
function cockroachLine(line: string): PlanLine {
  const column = DRAWING.exec(line)![0].length;
  const content = line.slice(column).trimEnd();
  if (content === '') return null;
  if (content.startsWith('• ')) return { kind: 'node', column, text: content.slice(2).trim() };
  return property(column, content);
}

/**
 * The plan in `text`, EXPLAIN's rows joined with newlines. Node ids are `n<pre-order index>`, from `n1`: the tree
 * prints each node before its children. Throws INTERNAL for text without a node.
 */
export function normalizeCockroach(text: string, analyzed: boolean): ExplainPlan {
  const tree = readTextTree(text, cockroachLine);
  if (!tree.root) throw notAPlan();
  // Each node's fields replace its placeholder in place, so the parents' children arrays stay right.
  for (const parsed of tree.nodes) Object.assign(parsed.node, toNode(parsed, analyzed));
  return {
    engine: 'cockroachdb',
    analyzed,
    root: tree.root,
    planningMs: analyzed ? milliseconds(tree.header.get('planning time')) : null,
    executionMs: analyzed ? milliseconds(tree.header.get('execution time')) : null,
    raw: { format: 'text', text: tree.text },
    highlights: [],
    truncated: tree.truncated,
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
  return normalizeCockroach(await planText(session, explainSql(sql, opts.analyze), opts), opts.analyze);
};
