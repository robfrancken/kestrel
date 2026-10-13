import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '../runtime/define';

// servers.* (suite integration design §4.6). Owner: I3 (WP 7.3); these reject with UNSUPPORTED until then.
const notYet = (): never => {
  throw suiteError('UNSUPPORTED', 'The mock core gets servers.* in WP 7.3');
};

export default defineMockHandlers({
  'servers.list': notYet,
  'servers.get': notYet,
  'servers.create': notYet,
  'servers.update': notYet,
  'servers.remove': notYet,
  'servers.test': notYet,
});
