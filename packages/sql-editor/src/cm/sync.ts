import { Annotation, type ChangeSpec, type Text } from '@codemirror/state';

/** Marks a transaction that applies the host's value, so it is not emitted back as `update:modelValue`. */
export const fromHost = Annotation.define<boolean>();

/** The smallest single change that turns `doc` into `next`: keeps the cursor and undo history meaningful. */
export function diffChange(doc: Text, next: string): ChangeSpec | null {
  const current = doc.toString();
  if (current === next) return null;
  let start = 0;
  const max = Math.min(current.length, next.length);
  while (start < max && current.charCodeAt(start) === next.charCodeAt(start)) start++;
  let endCurrent = current.length;
  let endNext = next.length;
  while (
    endCurrent > start &&
    endNext > start &&
    current.charCodeAt(endCurrent - 1) === next.charCodeAt(endNext - 1)
  ) {
    endCurrent--;
    endNext--;
  }
  return { from: start, to: endCurrent, insert: next.slice(start, endNext) };
}
