import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '#mock-core/runtime/define';

// code.queries.inline (query-lens design §4.3). Owner: C7 (WP 8.7); rejects with UNSUPPORTED until then.
const notYet = (): never => {
  throw suiteError('UNSUPPORTED', 'The mock core gets code.queries.inline in WP 8.7');
};

export default defineMockHandlers({ 'code.queries.inline': notYet });
