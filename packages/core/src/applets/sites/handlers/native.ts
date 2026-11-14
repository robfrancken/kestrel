import { defineHandlers } from '#core/server/handlers';
import { nativeEntitiesOf } from '../native/buckets';
import { nativeServiceOf } from '../native/service';

// Native services (local sites design §8, Phase 3 plan §3.3, SITES-17): one loopback instance per kind and line for
// every site, from managed runtimes. WP 13.17a runs Postgres and Mailpit; MySQL, MariaDB and Redis are WP 13.17b's.
// An S3 service's buckets (B8, WP 13.25): listed, created, emptied and removed through its own listener.

export default defineHandlers({

  'sites.native.list': (_params, { services }) => nativeServiceOf(services).list(),
  'sites.native.start': ({ id }, { services, origin, signal }) =>
    nativeServiceOf(services).start(id, origin, signal),
  'sites.native.stop': ({ id }, { services }) => nativeServiceOf(services).stop(id),
  'sites.native.logs': ({ id, tail }, { services }) => nativeServiceOf(services).logs(id, tail),
  'sites.native.remove': ({ id, data, typed }, { services, origin, signal }) =>
    nativeServiceOf(services).remove(id, data, typed, origin, signal),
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
