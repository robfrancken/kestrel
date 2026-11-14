// Query-lens design §6.2: comparing two runs, as pure functions over their snapshots (no Vue): the tree diff of
// results and dumps, the queries per shape, the writes, and the Myers line diff of output and code.

export { diffLines, type LineOp } from '@suite/ui-kit/line-diff';
export { diffQueries, type GroupRef, type QueriesDiff, type ShapeDiff } from './queries';
export { diffValues, type TreeDiff, type TreeDiffEntry } from './tree';
export { diffWrites, type WriteDiff } from './writes';
