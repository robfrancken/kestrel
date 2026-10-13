import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '../../../runtime/define';

// code.environments.* (run-code design §5). Owner: C3 (WP 8.3); these reject with UNSUPPORTED until then.
const notYet = (): never => {
  throw suiteError('UNSUPPORTED', 'The mock core gets code.* in WP 8.3');
};

export default defineMockHandlers({
  'code.environments.list': notYet,
  'code.environments.save': notYet,
});
