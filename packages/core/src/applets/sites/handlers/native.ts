import type { CoreServices } from '#core/services';
import { defineHandlers } from '#core/server/handlers';
import { nativeEntitiesOf } from '../native/buckets';
import { nativeServiceOf } from '../native/service';
import { sitesService } from '../service';

// Native services (local sites design §8, Phase 3 plan §3.3, SITES-17): one loopback instance per kind and line for
// every site, from managed runtimes. WP 13.17a runs Postgres and Mailpit; MySQL, MariaDB and Redis are WP 13.17b's.
// An S3 service's buckets (B8, WP 13.25): listed, created, emptied and removed through its own listener.

/**
 * The native services, once the sites service that owns the router exists: an instance's web UI is served only
 * through the router (#886's follow-up).
 */
function native(services: CoreServices) {
  sitesService(services);
  return nativeServiceOf(services);
}

export default defineHandlers({
  'sites.native.list': (_params, { services }) => native(services).list(),
  'sites.native.start': ({ id }, { services, origin, signal }) => native(services).start(id, origin, signal),
  'sites.native.stop': ({ id }, { services }) => native(services).stop(id),
  'sites.native.logs': ({ id, tail }, { services }) => native(services).logs(id, tail),
  'sites.native.remove': ({ id, data, typed }, { services, origin, signal }) =>
    native(services).remove(id, data, typed, origin, signal),
  'sites.native.entities.list': ({ id }, { services, signal }) => nativeEntitiesOf(services).list(id, signal),
  'sites.native.entities.create': (target, { services, origin, signal }) =>
    nativeEntitiesOf(services).create(target, origin, signal),
  'sites.native.entities.empty': async (target, { services, origin, signal }) => {
    await nativeEntitiesOf(services).drop(target, false, origin, signal);
    return null;
  },
  'sites.native.entities.remove': async (target, { services, origin, signal }) => {
    await nativeEntitiesOf(services).drop(target, true, origin, signal);
    return null;
  },
});
