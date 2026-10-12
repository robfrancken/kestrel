// Undo and redo over immutable snapshots (WP 2.2 item 6): the store pushes the snapshot it is leaving; undo hands
// back the previous one and keeps the current for redo. A new change forgets the redo side.

export interface History<T> {
  push(left: T): void;
  undo(current: T): T | undefined;
  redo(current: T): T | undefined;
  canUndo(): boolean;
  canRedo(): boolean;
  clear(): void;
}

export function createHistory<T>(limit: number): History<T> {
  const past: T[] = [];
  let future: T[] = [];
  return {
    push(left) {
      past.push(left);
      if (past.length > limit) past.shift();
      future = [];
    },
    undo(current) {
      const previous = past.pop();
      if (previous !== undefined) future.push(current);
      return previous;
    },
    redo(current) {
      const next = future.pop();
      if (next !== undefined) past.push(current);
      return next;
    },
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
    clear() {
      past.length = 0;
      future = [];
    },
  };
}
