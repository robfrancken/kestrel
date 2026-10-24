import { pendingHandlers } from '#core/server/handlers';

// Native services (local sites design §8, Phase 3 plan §3.3, SITES-17): MySQL, MariaDB, Postgres, Redis and Mailpit,
// one loopback instance per kind and line for every site. WP 13.17 implements them.

export default pendingHandlers('13.17', [
  'sites.native.list',
  'sites.native.start',
  'sites.native.stop',
  'sites.native.logs',
  'sites.native.remove',
]);
