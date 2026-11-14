import { defineHandlers, pendingHandlers } from '#core/server/handlers';
import { nativeServiceOf } from '../native/service';

// Native services (local sites design §8, Phase 3 plan §3.3, SITES-17): one loopback instance per kind and line for
// every site, from managed runtimes. WP 13.17a runs Postgres and Mailpit; MySQL, MariaDB and Redis are WP 13.17b's.
// An S3 service's buckets (B8, 2.76.0) are UNSUPPORTED until their core work (WP 13.25) lands; the mock answers them.

export default defineHandlers({
  ...pendingHandlers('13.25', [
    'sites.native.entities.list',
    'sites.native.entities.create',
    'sites.native.entities.empty',
    'sites.native.entities.remove',
  ]),
  'sites.native.list': (_params, { services }) => nativeServiceOf(services).list(),
  'sites.native.start': ({ id }, { services, origin, signal }) =>
    nativeServiceOf(services).start(id, origin, signal),
  'sites.native.stop': ({ id }, { services }) => nativeServiceOf(services).stop(id),
  'sites.native.logs': ({ id, tail }, { services }) => nativeServiceOf(services).logs(id, tail),
  'sites.native.remove': ({ id, data, typed }, { services, origin, signal }) =>
    nativeServiceOf(services).remove(id, data, typed, origin, signal),
});
