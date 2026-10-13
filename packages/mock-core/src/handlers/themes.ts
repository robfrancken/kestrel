import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '../runtime/define';

// themes.* (theming design §5). Owner: T3 (WP 9.3); these reject with UNSUPPORTED until then.
const notYet = (): never => {
  throw suiteError('UNSUPPORTED', 'The mock core gets themes.* in WP 9.3');
};

export default defineMockHandlers({
  'themes.list': notYet,
  'themes.get': notYet,
  'themes.import': notYet,
  'themes.save': notYet,
  'themes.remove': notYet,
  'themes.reveal': notYet,
});
