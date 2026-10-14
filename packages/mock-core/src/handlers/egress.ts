import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '../runtime/define';

// egress.* (suite principles §3.4). Owner: F2 (WP 11.2); these reject with UNSUPPORTED until then.
const notYet = (): never => {
  throw suiteError('UNSUPPORTED', 'The mock core gets egress.* in WP 11.2');
};

export default defineMockHandlers({
  'egress.ledger': notYet,
  'egress.export': notYet,
});
