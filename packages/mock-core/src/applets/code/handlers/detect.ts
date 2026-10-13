import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '../../../runtime/define';

// code.detect and code.classNames (run-code design §5). Owner: C3 (WP 8.3); these reject with UNSUPPORTED until then.
const notYet = (): never => {
  throw suiteError('UNSUPPORTED', 'The mock core gets code.* in WP 8.3');
};

export default defineMockHandlers({
  'code.detect': notYet,
  'code.classNames': notYet,
});
