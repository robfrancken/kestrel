import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '../runtime/define';

// timeline.* (suite principles §6). Owner: F4 (WP 11.4); these reject with UNSUPPORTED until then.
const notYet = (): never => {
  throw suiteError('UNSUPPORTED', 'The mock core gets timeline.* in WP 11.4');
};

export default defineMockHandlers({
  'timeline.list': notYet,
  'timeline.export': notYet,
});
