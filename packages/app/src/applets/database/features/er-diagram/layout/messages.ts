import { layoutDiagram, type LayoutInput, type LayoutResult } from './layout';

// What the layout worker and the tab say to each other (WP 5.8 plan §2.4). Both sides check what they receive: the
// worker takes finite numbers only, and the tab takes a result that places every node it asked about.

export type WorkerRequest = { type: 'layout'; input: LayoutInput };
export type WorkerReply =
  { type: 'ready' } | { type: 'done'; result: LayoutResult } | { type: 'failed'; message: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
/** An object with exactly these keys, each a finite number. */
const numbers = (value: unknown, keys: readonly string[]): boolean =>
  isRecord(value) && Object.keys(value).length === keys.length && keys.every((k) => finite(value[k]));

export function isLayoutInput(value: unknown): value is LayoutInput {
  return (
    isRecord(value) &&
    Array.isArray(value['nodes']) &&
    Array.isArray(value['edges']) &&
    value['nodes'].every((n) => numbers(n, ['id', 'width', 'height'])) &&
    value['edges'].every((e) => numbers(e, ['from', 'to']))
  );
}

/** A finished layout of `count` nodes, or a reported failure. */
export function isLayoutReply(
  value: unknown,
  count: number,
): value is Exclude<WorkerReply, { type: 'ready' }> {
  if (!isRecord(value)) return false;
  if (value['type'] === 'failed') return typeof value['message'] === 'string';
  const result = value['result'];
  return (
    value['type'] === 'done' &&
    isRecord(result) &&
    finite(result['width']) &&
    finite(result['height']) &&
    Array.isArray(result['positions']) &&
    result['positions'].length === count &&
    result['positions'].every((p) => numbers(p, ['x', 'y']))
  );
}

/** The worker's answer to one message. */
export function handleLayoutMessage(data: unknown): WorkerReply {
  if (!isRecord(data) || data['type'] !== 'layout' || !isLayoutInput(data['input']))
    return { type: 'failed', message: 'Not a layout request' };
  try {
    return { type: 'done', result: layoutDiagram(data['input']) };
  } catch (error) {
    return { type: 'failed', message: error instanceof Error ? error.message : String(error) };
  }
}
