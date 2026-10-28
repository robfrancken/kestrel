import { suiteError, type ExplainNode, type ExplainPlan } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';

import {
  planText,
  property,
  readTextTree,
  type PlanLine,
  type TextNode,
} from '#driver-postgres/explain/text-tree';

// DriverDescriptor.explainPlan on Redshift (WP 5.6 plan §2.3, Task 5.3). EXPLAIN answers Postgres's text layout in one
// QUERY PLAN column: `XN Hash Join DS_DIST_OUTER  (cost=2.52..58653620.93 rows=8712 width=43)`, its properties
// (`Hash Cond: …`) two columns further in, and children as `->  ` lines. There is no ANALYZE and no JSON. The text
// comes from the server: readTextTree bounds it, numbers are checked and `extra` is built with Object.fromEntries.

type ExplainPlanFn = NonNullable<DriverDescriptor['explainPlan']>;

const notAPlan = () => suiteError('INTERNAL', 'Redshift answered EXPLAIN with something that is not a plan');

/**
 * A node's line: its text, then `(cost=<startup>..<total> rows=<n> width=<n>)`. The text ends at a non-space, so each
 * run of spaces is tried once: a lazy `.*?` before `\s+` retried every run from each of its characters (quadratic).
 */
const NODE = /^(.*\S)\s+\(cost=(\d+(?:\.\d+)?)\.\.(\d+(?:\.\d+)?) rows=(\d+) width=(\d+)\)$/;

/** What `detail` shows: the first of these the node has. */
const DETAIL_KEYS = ['Hash Cond', 'Merge Cond', 'Join Filter', 'Filter', 'Sort Key', 'Group Key'];

/** One row of the plan: a `->  ` child, a line with a cost (the top node), a property, or a note. */
function redshiftLine(line: string): PlanLine {
  const indent = /^ */.exec(line)![0].length;
  const content = line.slice(indent).trimEnd();
  // `----- Tables missing statistics: … -----` notes say nothing about a node.
  if (content === '' || content.startsWith('-----')) return null;
  const arrow = /^->\s+/.exec(content);
  if (arrow) return { kind: 'node', column: indent + arrow[0].length, text: content.slice(arrow[0].length) };
  if (NODE.test(content)) return { kind: 'node', column: indent, text: content };
  return property(indent, content);
}

const number = (text: string | undefined): number | null => {
  const value = Number(text);
  return text !== undefined && Number.isFinite(value) && value >= 0 ? value : null;
};

function toNode({ node, properties }: TextNode): ExplainNode {
  const match = NODE.exec(node.type);
  const type = match ? match[1]! : node.type;
  const text = new Map(properties.filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  // `XN Seq Scan on dim_tbl d`: the table, then its alias.
  const scan = / on ("(?:[^"]|"")+"|\S+)(?: (\S+))?$/.exec(type);
  const distribution = /\b(DS_[A-Z_]+)\b/.exec(type)?.[1];
  const extra: [string, string | number | true][] = [
    ...(distribution ? [['distribution', distribution] as [string, string]] : []),
    ...(match ? [['width', Number(match[5])] as [string, number]] : []),
    ...(scan?.[2] ? [['alias', scan[2]] as [string, string]] : []),
    ...properties,
  ];
  return {
    ...node,
    type,
    relation: scan
      ? {
          connectionId: '',
          database: null,
          schema: null,
          name: scan[1]!.replace(/^"|"$/g, ''),
          kind: 'table',
        }
      : null,
    detail: DETAIL_KEYS.map((key) => text.get(key)).find((value) => value !== undefined) ?? null,
    estimatedRows: number(match?.[4]),
    startupCost: number(match?.[2]),
    totalCost: number(match?.[3]),
    fullScan: / Seq Scan /.test(` ${type} `),
    extra: Object.fromEntries(extra),
  };
}

/** The plan in `text`, EXPLAIN's rows joined with newlines: always plan-only. Throws INTERNAL for text without one. */
export function normalizeRedshift(text: string): ExplainPlan {
  const tree = readTextTree(text, redshiftLine);
  if (!tree.root) throw notAPlan();
  for (const parsed of tree.nodes) Object.assign(parsed.node, toNode(parsed));
  return {
    engine: 'redshift',
    analyzed: false,
    root: tree.root,
    planningMs: null,
    executionMs: null,
    raw: { format: 'text', text: tree.text },
    highlights: [],
    truncated: tree.truncated,
  };
}

/** Redshift has no EXPLAIN ANALYZE: a plan is only ever estimated. */
export const explainRedshift: ExplainPlanFn = async (session, sql, opts) => {
  if (opts.analyze) throw suiteError('UNSUPPORTED', 'Amazon Redshift has no EXPLAIN ANALYZE.');
  return normalizeRedshift(await planText(session, `EXPLAIN ${sql}`, opts));
};
