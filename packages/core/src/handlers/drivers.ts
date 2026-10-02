import { defineHandlers } from '../server/handlers';

// WP 1.6 owns this file. WP 0.2 implements drivers.list already: the registry is all it needs.
export default defineHandlers({
  'drivers.list': (_params, { services }) => services.drivers.list(),
});
