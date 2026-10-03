import { defineMockHandlers } from '../runtime/define';

// The console namespace has events only (spec 02 §5.20): `console.entry` is emitted by the runner, table pages,
// edits and structure changes through MockState.console(). This file exists so WP 2.3 has its place in the mock.
export default defineMockHandlers({});
