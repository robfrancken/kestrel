import boundaries from './rules/boundaries.js';

/** FreeTable's repository-specific ESLint rules. */
const plugin = {
  meta: { name: '@freetable/eslint-plugin', version: '0.0.0' },
  rules: { boundaries },
};

export default plugin;
