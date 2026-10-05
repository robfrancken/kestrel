import boundaries from './rules/boundaries.js';

/** Repository-specific ESLint rules. */
const plugin = {
  meta: { name: '@suite/eslint-plugin', version: '0.0.0' },
  rules: { boundaries },
};

export default plugin;
