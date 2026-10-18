import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '#mock-core/runtime/define';

// code.lint (query-lens design §5.6). Owner: C7 (WP 8.7); rejects with UNSUPPORTED until then.
const notYet = (): never => {
  throw suiteError('UNSUPPORTED', 'The mock core gets code.lint in WP 8.7');
};

export default defineMockHandlers({ 'code.lint': notYet });
