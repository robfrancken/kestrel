import { pendingHandlers } from '../server/handlers';

// themes.* (theming design §5). Owner: T3 (WP 9.3); these reject with UNSUPPORTED until then.
export default pendingHandlers('9.3', [
  'themes.list',
  'themes.get',
  'themes.import',
  'themes.save',
  'themes.remove',
  'themes.reveal',
]);
