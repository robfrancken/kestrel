// sax ships no types: every program that compiles this file, the core's too, needs the declaration beside it.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- a declared module can't be imported by path
/// <reference path="./sax.d.ts" />
import {
  EXPLAIN_MAX_DEPTH,
  EXPLAIN_MAX_NODES,
  EXPLAIN_RAW_MAX_BYTES,
  suiteError,
  type ExplainNode,
  type ExplainPlan,
} from '@suite/contracts';
import sax from 'sax';

// SQL Server's showplan XML as the visual explain's ExplainPlan (WP 5.3 plan §2.10). sax reads it as a stream, in
// strict mode: it fetches nothing and expands no external entity. The tree is built with a stack, never by recursion,
// so a hostile plan nested 20,000 deep only fills the caps: nodes past EXPLAIN_MAX_NODES or EXPLAIN_MAX_DEPTH are left
// out and the plan is `truncated`. A plan over SHOWPLAN_MAX_BYTES never reaches the parser.

export const SHOWPLAN_MAX_BYTES = 16 * 1024 * 1024;
export const planTooLarge = () => suiteError('QUERY_ERROR', 'This plan is too large to show.');

/** One statement of the batch: its text and type, its costs, and its operator tree. */
export interface ShowplanStatement {
  text: string;
  type: string;
  estimatedRows: number | null;
  cost: number | null;
  children: ExplainNode[];
}

interface Parsed {
  statements: ShowplanStatement[];
  compileMs: number | null;
  elapsedMs: number | null;
  truncated: boolean;
}

interface Open {
  node: ExplainNode;
  rows: number;
  executions: number;
  logical: number;
  physical: number;
  readAhead: number;
  threads: number;
}

const FULL_SCANS = new Set(['Table Scan', 'Clustered Index Scan', 'Index Scan']);
const LOOKUPS = new Set(['Clustered Index Seek', 'Index Seek', 'Key Lookup', 'RID Lookup']);
const SPILLS = new Set(['SpillToTempDb', 'SortSpillDetails', 'HashSpillDetails']);

const num = (text: string | undefined): number | null => {
  const n = text === undefined ? NaN : Number(text);
  return Number.isFinite(n) ? n : null;
};
const unbracket = (text: string | undefined): string | null =>
  text ? text.replace(/^\[(.*)\]$/s, '$1').replaceAll(']]', ']') : null;
const add = (sum: number | null, n: number | null): number | null => (n === null ? sum : (sum ?? 0) + n);
const unreadable = () => suiteError('QUERY_ERROR', "The server's plan couldn't be read.");

function parse(documents: readonly string[]): Parsed {
  const parsed: Parsed = { statements: [], compileMs: null, elapsedMs: null, truncated: false };
  let nodes = 0;
  for (const xml of documents) {
    const parser = sax.parser(true, { trim: true });
    let statement: ShowplanStatement | null = null;
    let ordinal = parsed.statements.length;
    /** The RelOps open around the parser, innermost last; null where one past the caps is left out. */
    const open: (Open | null)[] = [];
    const innermost = (): Open | null => open.at(-1) ?? null;
    parser.onerror = (error) => {
      throw error;
    };
    parser.onopentag = ({ name, attributes: a }) => {
      switch (name) {
        case 'StmtSimple':
        case 'StmtCond':
        case 'StmtCursor':
        case 'StmtUseDb':
          statement = {
            text: a['StatementText'] ?? '',
            type: a['StatementType'] ?? name,
            estimatedRows: num(a['StatementEstRows']),
            cost: num(a['StatementSubTreeCost']),
            children: [],
          };
          ordinal++;
          parsed.statements.push(statement);
          return;
        case 'QueryPlan':
          parsed.compileMs = add(parsed.compileMs, num(a['CompileTime']));
          return;
        case 'QueryTimeStats':
          parsed.elapsedMs = add(parsed.elapsedMs, num(a['ElapsedTime']));
          return;
        case 'RelOp': {
          const parent = innermost();
          if (
            statement === null ||
            (open.length > 0 && parent === null) ||
            open.length >= EXPLAIN_MAX_DEPTH ||
            nodes >= EXPLAIN_MAX_NODES
          ) {
            parsed.truncated ||= statement !== null;
            open.push(null);
            return;
          }
          nodes++;
          const physical = a['PhysicalOp'] ?? 'Operator';
          const node: ExplainNode = {
            id: `s${ordinal}.n${a['NodeId'] ?? nodes}`,
            type: physical,
            relation: null,
            detail: a['LogicalOp'] ?? null,
            estimatedRows: num(a['EstimateRows']),
            actualRows: null,
            loops: null,
            startupCost: null,
            totalCost: num(a['EstimatedTotalSubtreeCost']),
            actualTimeMs: null,
            buffers: null,
            spilled: null,
            fullScan: FULL_SCANS.has(physical) ? true : LOOKUPS.has(physical) ? false : null,
            extra: {
              EstimateIO: num(a['EstimateIO']),
              EstimateCPU: num(a['EstimateCPU']),
              Parallel: a['Parallel'] === '1' || a['Parallel'] === 'true',
              EstimatedExecutionMode: a['EstimatedExecutionMode'] ?? null,
            },
            children: [],
          };
          (parent ? parent.node.children : statement.children).push(node);
          open.push({ node, rows: 0, executions: 0, logical: 0, physical: 0, readAhead: 0, threads: 0 });
          return;
        }
        case 'RunTimeCountersPerThread': {
          const op = innermost();
          if (!op) return;
          op.threads++;
          op.rows += num(a['ActualRows']) ?? 0;
          op.executions += num(a['ActualExecutions']) ?? 0;
          op.logical += num(a['ActualLogicalReads']) ?? 0;
          op.physical += num(a['ActualPhysicalReads']) ?? 0;
          op.readAhead += num(a['ActualReadAheads']) ?? 0;
          const elapsed = num(a['ActualElapsedms']);
          if (elapsed !== null) op.node.actualTimeMs = Math.max(op.node.actualTimeMs ?? 0, elapsed);
          return;
        }
        case 'Object': {
          const op = innermost();
          if (!op || op.node.relation !== null || !a['Table']) return;
          op.node.relation = {
            connectionId: '',
            database: unbracket(a['Database']),
            schema: unbracket(a['Schema']),
            name: unbracket(a['Table']) ?? '',
            kind: 'table',
          };
          op.node.extra['index'] = unbracket(a['Index']);
          return;
        }
        default:
          if (SPILLS.has(name)) {
            const op = innermost();
            if (op) op.node.spilled = true;
          }
      }
    };
    parser.onclosetag = (name) => {
      if (name !== 'RelOp') return;
      const op = open.pop();
      if (!op || op.threads === 0) return;
      const { node } = op;
      node.loops = op.executions;
      node.actualRows = op.executions > 0 ? op.rows / op.executions : op.rows;
      node.buffers = {
        hit: Math.max(0, op.logical - op.physical),
        read: op.physical + op.readAhead,
        written: 0,
      };
      node.spilled ??= false;
    };
    try {
      parser.write(xml).close();
    } catch {
      throw unreadable();
    }
  }
  return parsed;
}

/** The statements of a batch's showplans, for the plan-only EXPLAIN's rows. */
export function showplanStatements(documents: readonly string[]): ShowplanStatement[] {
  if (documents.reduce((size, xml) => size + xml.length * 2, 0) > SHOWPLAN_MAX_BYTES) return [];
  return parse(documents).statements;
}

/** A batch's showplans (one document per statement, or several statements in one) as one ExplainPlan. */
export function normalizeShowplan(documents: string | readonly string[], analyzed: boolean): ExplainPlan {
  const list = typeof documents === 'string' ? [documents] : documents;
  if (list.reduce((size, xml) => size + xml.length * 2, 0) > SHOWPLAN_MAX_BYTES) throw planTooLarge();
  const parsed = parse(list);
  if (parsed.statements.length === 0) throw unreadable();
  const statements = parsed.statements.map((s, i): ExplainNode => ({
    id: `s${i + 1}`,
    type: s.type,
    relation: null,
    detail: s.text,
    estimatedRows: s.estimatedRows,
    actualRows: null,
    loops: null,
    startupCost: null,
    totalCost: s.cost,
    actualTimeMs: null,
    buffers: null,
    spilled: null,
    fullScan: null,
    extra: {},
    children: s.children,
  }));
  const root: ExplainNode =
    statements.length === 1
      ? statements[0]!
      : {
          ...statements[0]!,
          id: 'batch',
          type: 'Batch',
          detail: null,
          estimatedRows: null,
          totalCost: null,
          children: statements,
        };
  const raw = list.join('\n');
  const cut = Buffer.byteLength(raw) > EXPLAIN_RAW_MAX_BYTES;
  return {
    engine: 'sqlserver',
    analyzed,
    root,
    planningMs: parsed.compileMs,
    executionMs: analyzed ? parsed.elapsedMs : null,
    raw: { format: 'text', text: cut ? Buffer.from(raw).subarray(0, EXPLAIN_RAW_MAX_BYTES).toString() : raw },
    highlights: [],
    truncated: parsed.truncated || cut,
  };
}
