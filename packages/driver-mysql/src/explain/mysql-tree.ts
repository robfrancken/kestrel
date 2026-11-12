import { suiteError, type ExplainNode, type ExplainPlan } from '@suite/contracts';

import { blankNode, count, notAPlan, relationOf, type Aliases } from './shared';

// MySQL's EXPLAIN ANALYZE (tree text) into ExplainPlan (WP 5.9 plan, Task D2). Each `-> ` line is a step, nested
// four spaces deeper than its parent:
//
//   -> Filter: (suite_big.payload = 'row 5')  (cost=10087 rows=9976) (actual time=0.0623..32.1 rows=10000 loops=1)
//       -> Table scan on suite_big  (cost=10087 rows=99762) (actual time=0.0598..26.4 rows=100000 loops=1)
//
// A step's name is its text before ` on `, `:` or ` (`; what follows is its detail, and the word after ` on ` the
// table (an alias, resolved). A line in a layout this code doesn't know keeps its whole text as the name.

const NUMBER = String.raw`(\d+(?:\.\d+)?(?:e[+-]?\d+)?)`;
const ESTIMATE = new RegExp(String.raw`\s*\(cost=${NUMBER}(?:\.\.${NUMBER})? rows=${NUMBER}\)`, 'i');
const ACTUAL = new RegExp(
  String.raw`\s*\(actual time=${NUMBER}\.\.${NUMBER} rows=${NUMBER} loops=${NUMBER}\)`,
  'i',
);
const NEVER = /\s*\(never executed\)/i;
/** What MySQL 8.0 prints for a statement its iterator executor can't run, so it can't analyse it. */
const NOT_EXECUTABLE = '<not executable by iterator executor>';

/** The step's name and the rest of its label: before and after the first ` on `, `:` or ` (`. */
function split(label: string): { type: string; detail: string | null; table: string | null } {
  const cuts = [
    { at: label.indexOf(' on '), skip: 4, on: true },
    { at: label.indexOf(':'), skip: 1, on: false },
    { at: label.indexOf(' ('), skip: 1, on: false },
  ].filter((cut) => cut.at > 0);
  if (cuts.length === 0) return { type: label, detail: null, table: null };
  const cut = cuts.reduce((first, other) => (other.at < first.at ? other : first));
  const detail = label.slice(cut.at + cut.skip).trim();
  return {
    type: label.slice(0, cut.at).trim(),
    detail: detail === '' ? null : detail,
    table: cut.on ? (detail.split(' ')[0] ?? null) : null,
  };
}

function toNode(line: string, id: string, aliases: Aliases): ExplainNode {
  let label = line.trim().replace(/^->\s*/, '');
  const estimate = ESTIMATE.exec(label);
  const actual = ACTUAL.exec(label);
  const never = NEVER.test(label);
  label = label.replace(ESTIMATE, '').replace(ACTUAL, '').replace(NEVER, '').trim();
  const { type, detail, table } = split(label);
  const node = blankNode(id, type === '' ? label : type);
  node.detail = detail;
  node.relation = relationOf(table, aliases);
  node.fullScan = node.type === 'Table scan';
  if (estimate) {
    const [, from, to, rows] = estimate;
    node.startupCost = to === undefined ? null : count(from);
    node.totalCost = count(to ?? from);
    node.estimatedRows = count(rows);
  }
  if (actual) {
    const [, , last, rows, loops] = actual;
    node.actualRows = count(rows);
    node.loops = count(loops);
    // MySQL reports the time per loop.
    const end = count(last);
    node.actualTimeMs = end === null || node.loops === null ? null : end * node.loops;
  } else if (never) Object.assign(node, { actualRows: 0, loops: 0, actualTimeMs: 0 });
  return node;
}

/**
 * The plan in `tree`, the one cell EXPLAIN ANALYZE returns. `aliases` resolve the table names the plan shows. Node
 * ids are `n<line number>`, from `n1`. Throws UNSUPPORTED when MySQL couldn't analyse the statement, INTERNAL for
 * empty text.
 */
export function normalizeMysqlTree(tree: string, aliases: Aliases = new Map()): ExplainPlan {
  if (tree.includes(NOT_EXECUTABLE))
    throw suiteError(
      'UNSUPPORTED',
      'MySQL can’t run EXPLAIN ANALYZE on this statement. Show its plan without ANALYZE.',
    );
  const lines = tree.split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length === 0) throw notAPlan();

  // The open steps, each with its indentation: a line's parent is the nearest one indented less. The root is never
  // closed, so a later line as shallow as the first still goes under it: a plan has one root.
  const open: { indent: number; node: ExplainNode }[] = [];
  lines.forEach((line, i) => {
    const node = toNode(line, `n${i + 1}`, aliases);
    const indent = line.length - line.trimStart().length;
    while (open.length > 1 && open.at(-1)!.indent >= indent) open.pop();
    open.at(-1)?.node.children.push(node);
    open.push({ indent, node });
  });
  const top = open[0]!.node;
  return {
    engine: 'mysql',
    analyzed: true,
    root: top,
    planningMs: null,
    // The root runs once, so its time is the statement's.
    executionMs: top.actualTimeMs,
    raw: { format: 'text', text: tree },
    highlights: [],
    truncated: false,
  };
}
