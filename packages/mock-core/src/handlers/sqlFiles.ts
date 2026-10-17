import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '../runtime/define';

// sqlFiles.* (database 1.x §6.2). Owner: WP 10.4; these reject with UNSUPPORTED until then.
const notYet = (): never => {
  throw suiteError('UNSUPPORTED', 'The mock core gets sqlFiles.* in WP 10.4');
};

export default defineMockHandlers({
  'sqlFiles.read': notYet,
  'sqlFiles.write': notYet,
  'sqlFiles.stat': notYet,
});
