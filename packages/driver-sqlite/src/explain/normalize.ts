import {
  EXPLAIN_RAW_MAX_BYTES,
  suiteError,
  type CellValue,
  type ExplainNode,
  type ExplainPlan,
  type ObjectRef,
  type SchemaNode,
} from '@suite/contracts';
import { resolveSources } from '@suite/sql-tools';

// SQLite's EXPLAIN QUERY PLAN rows into ExplainPlan (WP 5.9 plan, Task D3). Each row names its parent, under a
// synthetic QUERY PLAN root. SQLite reports no counts, costs or timings, so those stay null. The tree is built and
// drawn with a stack, never by recursion, and the raw text stops growing past EXPLAIN_RAW_MAX_BYTES, which the core
// cuts at anyway. The driver returns the whole tree; the core cuts it to the contract's limits and adds the
// highlights.

/** One row of EXPLAIN QUERY PLAN. Its third column, `notused`, is SQLite's internal cost guess and is left out. */
export interface PlanRow {
  id: number;
  /** 0 for the top level. */
  parent: number;
  detail: string;
}

/** The table or view behind the name a SCAN or SEARCH shows, or null. */
export type RelationOf = (shown: string) => ObjectRef | null;

// Never quotes the rows: a plan holds the statement's names and literals.
const notAPlan = () =>
  suiteError('INTERNAL', 'SQLite answered EXPLAIN QUERY PLAN with something that is not a plan');

const integer = (cell: CellValue | undefined): cell is number =>
  typeof cell === 'number' && Number.isSafeInteger(cell);

/** The rows as the session returns them (`id, parent, notused, detail`). Throws INTERNAL for anything else. */
export function planRows(cells: readonly CellValue[][]): PlanRow[] {
  return cells.map(([id, parent, , detail]) => {
    if (!integer(id) || !integer(parent) || typeof detail !== 'string') throw notAPlan();
    return { id, parent, detail };
  });
}

// SQLite folds only ASCII letters when it compares names.
const fold = (name: string): string => name.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());

/**
 * The tables the statement's aliases stand for, by folded alias: a SCAN or SEARCH line shows the alias where the
 * statement gave one. An alias given to two different tables (in different subqueries) stands for neither: null.
 */
export function aliasTables(sql: string): ReadonlyMap<string, string | null> {
  const aliases = new Map<string, string | null>();
  for (const { schema, table, alias } of resolveSources(sql, 'sqlite')) {
    if (alias === null) continue;
    const key = fold(alias);
    const name = schema === null ? table : `${schema}.${table}`;
    aliases.set(key, aliases.has(key) && aliases.get(key) !== name ? null : name);
  }
  return aliases;
}

/**
 * Looks a shown name up among `objects` (the database's tables and views) the way SQLite would: `main.` optional. A
 * name that is one of `aliases` is the table it stands for.
 */
export function relationLookup(
  objects: readonly SchemaNode[],
  aliases: ReadonlyMap<string, string | null> = new Map(),
): RelationOf {
  const byName = new Map(objects.map(({ ref }) => [fold(ref.name), ref]));
  return (shown) => {
    const aliased = aliases.get(fold(shown));
    if (aliased === null) return null;
    const name = fold(aliased ?? shown);
    return byName.get(name) ?? (name.startsWith('main.') ? byName.get(name.slice(5)) : undefined) ?? null;
  };
}

/** What follows the name in a SCAN or SEARCH line (sqlite3WhereAddExplainText). */
const AFTER_NAME = [' EXISTS', ' USING ', ' VIRTUAL TABLE ', ' LEFT-JOIN'];
/** Sources SQLite names itself: constant rows, a VALUES list, a subquery or a nested join. */
const GENERATED = /^(?:CONSTANT ROW|\d+ CONSTANT ROWS?|\d+-ROW VALUES CLAUSE|\((?:subquery|join)-\d+\))$/;

/** A SCAN or SEARCH line's source: the name it shows (null for a generated source), and whether an index is used. */
function source(line: string): { verb: string; name: string | null; indexed: boolean } | null {
  const verb = /^(SCAN|SEARCH) /.exec(line);
  if (!verb) return null;
  const rest = line.slice(verb[0].length);
  const end = Math.min(
    ...AFTER_NAME.map((marker) => rest.indexOf(marker)).filter((at) => at >= 0),
    rest.length,
  );
  const name = rest.slice(0, end);
  const after = rest.slice(end);
  return {
    verb: verb[1] ?? '',
    name: GENERATED.test(name) ? null : name,
    indexed: after.startsWith(' USING ') || after.startsWith(' VIRTUAL TABLE '),
  };
}

/** Whether a line names a table SQLite scans or searches, so `relationOf` has something to find. */
export const scansTable = (line: string): boolean => Boolean(source(line)?.name);

const UPPER_WORD = /^[A-Z][A-Z-]*$/;
/** Words that end a type: a name (which may be upper-case too) or a clause follows them. */
const LAST_WORDS = new Set(['SCAN', 'SEARCH', 'MATERIALIZE', 'CO-ROUTINE', 'RIGHT-JOIN', 'ON', 'B-TREE']);

/** The leading upper-case words are the type (`USE TEMP B-TREE`), the rest the detail (`FOR GROUP BY`). */
function typeAndDetail(line: string): { type: string; detail: string | null } {
  const words = line.split(' ');
  let count = 0;
  while (count < words.length && UPPER_WORD.test(words[count] ?? '')) {
    if (LAST_WORDS.has(words[count++] ?? '')) break;
  }
  if (count === 0) return { type: line, detail: null };
  return { type: words.slice(0, count).join(' '), detail: words.slice(count).join(' ') || null };
}

function toNode(line: string, relationOf: RelationOf): ExplainNode {
  const scanned = source(line);
  return {
    id: '',
    ...typeAndDetail(line),
    relation: scanned?.name ? relationOf(scanned.name) : null,
    estimatedRows: null,
    actualRows: null,
    loops: null,
    startupCost: null,
    totalCost: null,
    actualTimeMs: null,
    buffers: null,
    spilled: null,
    // A SCAN without USING … INDEX reads the whole table; a SEARCH never does.
    fullScan: scanned?.verb === 'SCAN' && scanned.name !== null && !scanned.indexed,
    extra: {},
    children: [],
  };
}

/** A node with the line it came from, which `raw` draws. */
interface Built {
  node: ExplainNode;
  line: string;
  children: Built[];
}

const built = (node: ExplainNode, line: string): Built => ({ node, line, children: [] });

/**
 * The plan `rows` describe. A row hangs under the earlier row its `parent` names, or under the root when no earlier
 * row has that id. Node ids are `n<pre-order index>`, the root `n1`. `raw` is the tree as the sqlite3 shell draws it.
 */
export function normalizeSqlite(rows: readonly PlanRow[], relationOf: RelationOf): ExplainPlan {
  const root = built({ ...toNode('', relationOf), type: 'QUERY PLAN', detail: null }, 'QUERY PLAN');
  const byId = new Map<number, Built>();
  for (const row of rows) {
    const child = built(toNode(row.detail, relationOf), row.detail);
    const parent = (row.parent === 0 ? undefined : byId.get(row.parent)) ?? root;
    parent.children.push(child);
    parent.node.children.push(child.node);
    byId.set(row.id, child);
  }

  // Pre-order, drawing each line as the sqlite3 shell does: `|--` before a row with a later sibling, `` `-- `` before
  // the last, and `|  ` or three spaces below them. Past the limit only the ids are still given out.
  const lines: string[] = [];
  let size = 0;
  let index = 0;
  const stack: { at: Built; prefix: string; last: boolean }[] = [{ at: root, prefix: '', last: true }];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const { at, prefix, last } = next;
    at.node.id = `n${++index}`;
    const drawing = size <= EXPLAIN_RAW_MAX_BYTES;
    if (drawing) {
      const line = at === root ? at.line : `${prefix}${last ? '`--' : '|--'}${at.line}`;
      lines.push(line);
      size += line.length + 1;
    }
    const below = !drawing || at === root ? '' : `${prefix}${last ? '   ' : '|  '}`;
    const { children } = at;
    for (let i = children.length - 1; i >= 0; i--)
      stack.push({ at: children[i]!, prefix: below, last: i === children.length - 1 });
  }

  return {
    engine: 'sqlite',
    analyzed: false,
    root: root.node,
    planningMs: null,
    executionMs: null,
    raw: { format: 'text', text: lines.join('\n') },
    highlights: [],
    truncated: false,
  };
}
