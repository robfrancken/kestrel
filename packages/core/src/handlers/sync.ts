import { defineHandlers, pendingHandlers } from '../server/handlers';

// sync.* (WP 5.20, 2.47.0): settings and connection sync through a folder or a git repository. WP 5.20 PR 6 adds the
// service, the handlers, the grant and watching; until then each answers UNSUPPORTED.

export default defineHandlers(
  pendingHandlers('5.20', [
    'sync.status',
    'sync.configure',
    'sync.disable',
    'sync.now',
    'sync.setPassphrase',
    'sync.items',
    'sync.resolve',
  ]),
);
