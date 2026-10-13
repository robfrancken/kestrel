import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '../../../runtime/define';

// code.run and code.cancel (run-code design §5). Owner: C3 (WP 8.3); these reject with UNSUPPORTED until then.
const notYet = (): never => {
  throw suiteError('UNSUPPORTED', 'The mock core gets code.* in WP 8.3');
};

export default defineMockHandlers({
  'code.run': notYet,
  'code.cancel': notYet,
});
