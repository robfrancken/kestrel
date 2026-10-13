import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '../runtime/define';

// projects.* (suite integration design §4.6). Owner: I3 (WP 7.3); these reject with UNSUPPORTED until then.
const notYet = (): never => {
  throw suiteError('UNSUPPORTED', 'The mock core gets projects.* in WP 7.3');
};

export default defineMockHandlers({
  'projects.list': notYet,
  'projects.get': notYet,
  'projects.detect': notYet,
  'projects.create': notYet,
  'projects.update': notYet,
  'projects.remove': notYet,
  'projects.writeFile': notYet,
  'projects.link': notYet,
  'projects.unlink': notYet,
  'projects.resolve': notYet,
});
