import { compareSchemas, scriptDiff } from '../diff';
import { defineHandlers, pendingHandlers } from '../server/handlers';

// diff.* (WP 5.12): compare two schemas of one engine family and script a selection of the differences. diff.apply
// stays pending until WP 5.12's apply PR.
export default defineHandlers({
  'diff.compare': (params, { services, origin, signal }) => compareSchemas(services, params, origin, signal),
  // A refusal becomes a rejection, as for every handler.
  'diff.script': (params, { services }) => Promise.resolve().then(() => scriptDiff(services, params)),
  ...pendingHandlers('5.12', ['diff.apply']),
});
