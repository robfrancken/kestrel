import { pendingHandlers } from '../server/handlers';

// accounts.* (review design §3.2, §3.6): frozen by WP 14.1, built in WP 14.2 (the device flow, tokens and refresh in
// src/accounts/). A core without them answers UNSUPPORTED.
export default pendingHandlers('14.2', [
  'accounts.list',
  'accounts.signIn.start',
  'accounts.signIn.cancel',
  'accounts.addToken',
  'accounts.test',
  'accounts.remove',
]);
