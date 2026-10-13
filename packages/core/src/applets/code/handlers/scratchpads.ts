import { pendingHandlers } from '../../../server/handlers';

// code.scratchpads.* (run-code design §5). Owner: C2 (WP 8.2); these reject with UNSUPPORTED until then.
export default pendingHandlers('8.2', [
  'code.scratchpads.list',
  'code.scratchpads.get',
  'code.scratchpads.create',
  'code.scratchpads.update',
  'code.scratchpads.remove',
  'code.scratchpads.saveToRepository',
  'code.scratchpads.writeShared',
]);
