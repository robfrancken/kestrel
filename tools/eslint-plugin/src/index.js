import boundaries from './rules/boundaries.js';
import noRawColors from './rules/no-raw-colors.js';
import noRawNetwork from './rules/no-raw-network.js';

/** Repository-specific ESLint rules. */
const plugin = {
  meta: { name: '@suite/eslint-plugin', version: '0.0.0' },
  rules: { boundaries, 'no-raw-colors': noRawColors, 'no-raw-network': noRawNetwork },
};

export default plugin;
