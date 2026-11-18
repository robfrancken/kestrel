import {
  EXPLAIN_MAX_DEPTH,
  EXPLAIN_MAX_NODES,
  EXPLAIN_RAW_MAX_BYTES,
  type ExplainNode,
} from '@suite/contracts';
import { reportStatement, type DriverSession, type IntrospectOptions } from '@suite/driver-api';

// Plans that come as indented text, one row per line (WP 5.6): CockroachDB's tree and Redshift's QUERY PLAN. Each
// engine says what one line is; this builds the tree. The text comes from the server, so none of it is trusted: at
// most EXPLAIN_RAW_MAX_BYTES of it is kept, no node is made past EXPLAIN_MAX_NODES or EXPLAIN_MAX_DEPTH (the plan is
// then `truncated`), and the tree is read line by line, never by recursion, in time proportional to the text.

/** One line, as an engine reads it: a node, a property (`key: value`, or a flag), or nothing to read. */
export type PlanLine =
  | { kind: 'node'; column: number; text: string }
  | { kind: 'property'; column: number; key: string; value: string | true }
  | null;

export interface TextNode {
  node: ExplainNode;
  /** The column the node's text starts at: its children and properties are indented past it. */
  column: number;
  properties: [key: string, value: string | true][];
}

export interface TextTree {
  /** The text that was read: at most EXPLAIN_RAW_MAX_BYTES of the server's. */
  text: string;
  /** Properties before the first node. */
  header: Map<string, string>;
  /** Every node made, in pre-order; each one's `node.type` is its line's text until the engine fills it in. */
  nodes: TextNode[];
  root: ExplainNode | null;
  truncated: boolean;
}

/** A node of type `type` that knows nothing else yet. */
export const blankNode = (id: string, type: string): ExplainNode => ({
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
 * The tree in `text`, read one line at a time with `read`. A node's parent is the nearest node above it whose column is
 * left of its own, and a property belongs to the nearest node left of it; properties before the first node are the
 * header. A node past the limits, or a second tree, isn't made, and neither is anything indented under it.
 */
export function readTextTree(text: string, read: (line: string) => PlanLine): TextTree {
  const kept = bounded(text);
  let truncated = kept.cut;
  const header = new Map<string, string>();
  const nodes: TextNode[] = [];
  let root: ExplainNode | null = null;
  // The nodes on the path to the line being read: at most EXPLAIN_MAX_DEPTH.
  const path: TextNode[] = [];
  // The column of a node that wasn't made: the lines indented past it are its own, and are skipped.
  let skipped: number | null = null;
  for (const raw of kept.text.split('\n')) {
    const line = read(raw);
    if (line === null || (skipped !== null && line.column > skipped)) continue;
    if (line.kind === 'node') {
      skipped = null;
      while (path.length > 0 && path.at(-1)!.column >= line.column) path.pop();
      const parent = path.at(-1);
      if (nodes.length === EXPLAIN_MAX_NODES || path.length === EXPLAIN_MAX_DEPTH || (!parent && root)) {
        truncated = true;
        skipped = line.column;
        continue;
      }
      const made: TextNode = {
        node: blankNode(`n${nodes.length + 1}`, line.text),
        column: line.column,
        properties: [],
      };
      if (parent) parent.node.children.push(made.node);
      else root = made.node;
      path.push(made);
      nodes.push(made);
      continue;
    }
    if (nodes.length === 0) {
      if (typeof line.value === 'string') header.set(line.key, line.value);
      continue;
    }
    let owner = path[0];
    for (let i = path.length - 1; i >= 0; i--)
      if (path[i]!.column < line.column) {
        owner = path[i];
        break;
      }
    owner?.properties.push([line.key, line.value]);
  }
  return { text: kept.text, header, nodes, root, truncated };
}

/** `key: value`, or a flag (`parallel`) with no value. */
export function property(column: number, content: string): PlanLine {
  const colon = content.indexOf(': ');
  return colon === -1
    ? { kind: 'property', column, key: content, value: true }
    : { kind: 'property', column, key: content.slice(0, colon), value: content.slice(colon + 2) };
}

/**
 * Runs `statement` (an EXPLAIN) and returns its rows' first cells joined with newlines. Rows past EXPLAIN_RAW_MAX_BYTES
 * aren't kept: readTextTree cuts the text to the limit and marks the plan.
 */
export async function planText(
  session: DriverSession,
  statement: string,
  opts: { signal: AbortSignal } & IntrospectOptions,
): Promise<string> {
  const encoder = new TextEncoder();
  const lines: string[] = [];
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
            const cell = row[0];
            const line = typeof cell === 'string' ? cell : '';
            bytes += encoder.encode(line).length + 1;
            lines.push(line);
          }
          return Promise.resolve();
        },
      }),
    () => lines.length,
  );
  return lines.join('\n');
}
