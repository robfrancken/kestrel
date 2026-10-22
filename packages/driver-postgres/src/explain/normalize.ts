import { suiteError, type ExplainNode, type ExplainPlan, type ObjectRef } from '@suite/contracts';

// Postgres's EXPLAIN (FORMAT JSON, VERBOSE[, ANALYZE, BUFFERS]) into ExplainPlan (WP 5.9 plan, Task D1). The text
// comes from the server, so none of it is trusted: every number is checked, `extra` takes only scalars and is built
// with Object.fromEntries (a `__proto__` key stays data), and the tree is walked with a stack, never by recursion. The
// driver returns the whole tree; the core cuts it to the contract's limits and adds the highlights.

type Json = Record<string, unknown>;
type Scalar = string | number | boolean | null;

/** Keys that become ExplainNode fields, so `extra` doesn't repeat them. `Output` (VERBOSE) stays in `raw` only. */
const MAPPED = new Set([
  'Node Type',
  'Parallel Aware',
  'Relation Name',
  'Schema',
  'Plan Rows',
  'Actual Rows',
  'Actual Loops',
  'Startup Cost',
  'Total Cost',
  'Actual Total Time',
  'Shared Hit Blocks',
  'Shared Read Blocks',
  'Shared Written Blocks',
  'Plans',
  'Output',
]);

/** What `detail` shows: the first of these the node has. */
const DETAIL_KEYS = [
  'Index Cond',
  'Hash Cond',
  'Merge Cond',
  'Join Filter',
  'Filter',
  'Sort Key',
  'Group Key',
];

// Never quotes the server's text: a plan holds the statement's literals.
const notAPlan = () => suiteError('INTERNAL', 'Postgres answered EXPLAIN with something that is not a plan');

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const own = (plan: Json, key: string): unknown => (Object.hasOwn(plan, key) ? plan[key] : undefined);

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A string, or a list of them joined (`Sort Key`, `Group Key`). */
function text(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) return value.join(', ');
  return null;
}

/** A value `extra` keeps: a scalar, or a list of scalars joined. Objects and nested lists are left out. */
function scalar(value: unknown): Scalar | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value) && value.every((item) => ['string', 'number', 'boolean'].includes(typeof item)))
    return value.join(', ');
  return undefined;
}

function relation(plan: Json): ObjectRef | null {
  const name = own(plan, 'Relation Name');
  if (typeof name !== 'string') return null;
  const schema = own(plan, 'Schema');
  return {
    connectionId: '',
    database: null,
    schema: typeof schema === 'string' ? schema : null,
    name,
    kind: 'table',
  };
}

function buffers(plan: Json): ExplainNode['buffers'] {
  const [hit, read, written] = ['Shared Hit Blocks', 'Shared Read Blocks', 'Shared Written Blocks'].map(
    (key) => count(own(plan, key)),
  );
  if (hit === null && read === null && written === null) return null;
  return { hit: hit ?? 0, read: read ?? 0, written: written ?? 0 };
}

/** Known only where Postgres reports where the work went: a sort's space type, a hash's or hashed aggregate's batches. */
function spilled(plan: Json): boolean | null {
  if (Object.hasOwn(plan, 'Sort Space Type')) return own(plan, 'Sort Space Type') === 'Disk';
  const batches = count(own(plan, 'Hash Batches')) ?? count(own(plan, 'HashAgg Batches'));
  return batches === null ? null : batches > 1;
}

function toNode(plan: Json, id: string, analyzed: boolean): ExplainNode {
  const nodeType = own(plan, 'Node Type');
  const type = typeof nodeType === 'string' ? nodeType : 'Unknown';
  const loops = analyzed ? count(own(plan, 'Actual Loops')) : null;
  const totalTime = analyzed ? count(own(plan, 'Actual Total Time')) : null;
  return {
    id,
    type: own(plan, 'Parallel Aware') === true ? `Parallel ${type}` : type,
    relation: relation(plan),
    detail: DETAIL_KEYS.map((key) => text(own(plan, key))).find((value) => value !== null) ?? null,
    estimatedRows: count(own(plan, 'Plan Rows')),
    actualRows: analyzed ? count(own(plan, 'Actual Rows')) : null,
    loops,
    startupCost: count(own(plan, 'Startup Cost')),
    totalCost: count(own(plan, 'Total Cost')),
    // Postgres reports the time per loop.
    actualTimeMs: totalTime === null || loops === null ? null : totalTime * loops,
    buffers: analyzed ? buffers(plan) : null,
    spilled: analyzed ? spilled(plan) : null,
    fullScan: type === 'Seq Scan',
    extra: Object.fromEntries(
      Object.entries(plan).flatMap(([key, value]) => {
        const kept = MAPPED.has(key) ? undefined : scalar(value);
        return kept === undefined ? [] : [[key, kept] as const];
      }),
    ),
    children: [],
  };
}

/**
 * The plan in `text`, the one JSON cell EXPLAIN (FORMAT JSON) returns: `[{ Plan, "Planning Time"?, "Execution
 * Time"? }]`. Node ids are `n<pre-order index>`, from `n1`. Throws INTERNAL for text that isn't such a plan.
 */
export function normalizePg(text: string, analyzed: boolean): ExplainPlan {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw notAPlan();
  }
  const top: unknown = Array.isArray(parsed) ? parsed[0] : undefined;
  if (!isObject(top) || !isObject(own(top, 'Plan'))) throw notAPlan();

  const roots: ExplainNode[] = [];
  const stack: { plan: unknown; into: ExplainNode[] }[] = [{ plan: own(top, 'Plan'), into: roots }];
  let index = 0;
  for (let next = stack.pop(); next; next = stack.pop()) {
    if (!isObject(next.plan)) throw notAPlan();
    const children = own(next.plan, 'Plans') ?? [];
    if (!Array.isArray(children)) throw notAPlan();
    const node = toNode(next.plan, `n${++index}`, analyzed);
    next.into.push(node);
    // Pushed last-first, so they pop first-first: pre-order.
    for (let i = children.length - 1; i >= 0; i--) stack.push({ plan: children[i], into: node.children });
  }

  return {
    engine: 'postgres',
    analyzed,
    root: roots[0]!,
    planningMs: count(own(top, 'Planning Time')),
    executionMs: count(own(top, 'Execution Time')),
    raw: { format: 'json', text },
    highlights: [],
    truncated: false,
  };
}
