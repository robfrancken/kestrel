import { pendingHandlers } from '../server/handlers';

// snippets.* (WP 5.13 PR 1): frozen for WP 5.13's snippets PR, which replaces these stubs.
export default pendingHandlers('5.13', ['snippets.readFile', 'snippets.writeFile']);
