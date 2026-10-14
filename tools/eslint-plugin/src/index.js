import boundaries from './rules/boundaries.js';
import noDeepRelative from './rules/no-deep-relative.js';
import noRawColors from './rules/no-raw-colors.js';

/** Repository-specific ESLint rules. */
const plugin = {
  meta: { name: '@suite/eslint-plugin', version: '0.0.0' },
  rules: { boundaries, 'no-deep-relative': noDeepRelative, 'no-raw-colors': noRawColors },
};

export default plugin;
