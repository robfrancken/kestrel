import { runtimeInternals } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';

// servers.* (suite integration design §4.2), onto the servers service.
export default defineHandlers({
  'servers.list': (_params, { services }) => runtimeInternals(services).servers.list(),
  'servers.get': ({ id }, { services }) => runtimeInternals(services).servers.get(id),
  'servers.create': ({ draft }, { services }) => runtimeInternals(services).servers.create(draft),
  'servers.update': ({ id, draft }, { services }) => runtimeInternals(services).servers.update(id, draft),
  'servers.remove': ({ id }, { services }) => runtimeInternals(services).servers.remove(id),
  'servers.test': ({ id }, { services, origin, signal }) =>
    runtimeInternals(services).servers.test(id, origin, signal),
});
