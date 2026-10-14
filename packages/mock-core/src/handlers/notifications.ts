import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '../runtime/define';

// notifications.* (suite principles §7). Owner: F4 (WP 11.4); these reject with UNSUPPORTED until then.
const notYet = (): never => {
  throw suiteError('UNSUPPORTED', 'The mock core gets notifications.* in WP 11.4');
};

export default defineMockHandlers({
  'notifications.list': notYet,
  'notifications.markRead': notYet,
});
