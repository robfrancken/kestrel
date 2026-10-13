import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '../../../runtime/define';

// code.scratchpads.* (run-code design §5). Owner: C3 (WP 8.3); these reject with UNSUPPORTED until then.
const notYet = (): never => {
  throw suiteError('UNSUPPORTED', 'The mock core gets code.* in WP 8.3');
};

export default defineMockHandlers({
  'code.scratchpads.list': notYet,
  'code.scratchpads.get': notYet,
  'code.scratchpads.create': notYet,
  'code.scratchpads.update': notYet,
  'code.scratchpads.remove': notYet,
  'code.scratchpads.saveToRepository': notYet,
  'code.scratchpads.writeShared': notYet,
});
