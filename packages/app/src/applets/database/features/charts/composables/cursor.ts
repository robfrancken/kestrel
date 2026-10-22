import { shallowRef, type ShallowRef } from 'vue';

// The plot's cursor state (WP 5.15 plan §2.6): refs in a plain object that the plot moves and ChartCursor draws. The
// plot's template passes the object on without reading the refs, so moving the cursor re-renders only ChartCursor.

export interface CursorState {
  /** The position the cursor is on. */
  at: ShallowRef<number | null>;
  /** The series ↑ and ↓ are on. */
  series: ShallowRef<number>;
  visible: ShallowRef<boolean>;
  /** Bumped when the keyboard moves the cursor: the live region speaks. */
  spoken: ShallowRef<number>;
}

export const createCursor = (): CursorState => ({
  at: shallowRef<number | null>(null),
  series: shallowRef(0),
  visible: shallowRef(false),
  spoken: shallowRef(0),
});
