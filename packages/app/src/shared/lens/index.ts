// Query-lens design §3.3: the renderer's lens, pure functions over a run's events (no Vue): shapes, duplicates, N+1
// groups, slow queries, the summary line and the gutter markers. Shared (capture and snapshot design §7): `code`'s
// workbench reads a run's queries with it, and `sites`' request inspector a captured request's.

export { analyse, type Lens, type LensGroup, type LensQuery, type QueryEvent } from './analyse';
export { gutterMarks } from './gutter';
export { explainState } from './explain';
export { dialectForDriver, queryShape } from './shape';
export { summaryParts } from './summary';
