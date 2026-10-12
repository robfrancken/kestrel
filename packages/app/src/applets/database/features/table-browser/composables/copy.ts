// Copy (WP 2.2 item 10, DATA-9): the grid reports ranges in its source's column positions, which here are the
// user's column order; results.copy wants the result's. The mapping lives in shared/grid, as query results need it
// too.

export { mapRanges } from '../../../../../shared/grid/column-layout';
