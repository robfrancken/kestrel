import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '#mock-core/runtime/define';

// code.history.* and code.exportMarkdown (query-lens design §6.1, §6.3). Owner: C7 (WP 8.7); these reject with
// UNSUPPORTED until then.
const notYet = (): never => {
  throw suiteError('UNSUPPORTED', 'The mock core gets code.history.* and code.exportMarkdown in WP 8.7');
};

export default defineMockHandlers({
  'code.history.list': notYet,
  'code.history.get': notYet,
  'code.history.remove': notYet,
  'code.history.clear': notYet,
  'code.exportMarkdown': notYet,
});
