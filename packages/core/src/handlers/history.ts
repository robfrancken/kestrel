import { defineHandlers } from '../server/handlers';

// history.* (spec 02 §5.16). Entries are written by the query runner; these handlers read and delete them.
export default defineHandlers({
  'history.search': (query, { services }) => services.store.history.search(query),
  'history.delete': ({ ids }, { services }) => services.store.history.delete(ids),
  'history.clear': ({ connectionId }, { services }) => services.store.history.clear(connectionId),
});
