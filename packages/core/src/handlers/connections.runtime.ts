import { runtimeInternals } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';
import { refuseEnvPassword } from './connections.env';

// connections.test/open/close/state (spec 02 §5.4). The rest of connections.* is WP 1.7's (connections.store.ts).
export default defineHandlers({
  'connections.test': ({ draft, passwordFrom }, { services, origin, signal }) => {
    refuseEnvPassword(passwordFrom);
    return runtimeInternals(services).connections.test(draft, origin, signal);
  },
  'connections.open': ({ id }, { services, origin, signal }) =>
    runtimeInternals(services).connections.open(id, origin, signal),
  'connections.close': ({ id }, { services, origin }) => services.connections.close(id, origin),
  'connections.state': ({ id }, { services }) => runtimeInternals(services).connectionState(id),
});
