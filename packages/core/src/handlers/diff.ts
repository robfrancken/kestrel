import { applySchemaDiff, compareSchemas, scriptDiff } from '../diff';
import { defineHandlers } from '../server/handlers';

// diff.* (WP 5.12): compare two schemas of one engine family, script a selection of the differences, and apply it
// through the safety gate with origin `structure`.
export default defineHandlers({
  'diff.compare': (params, { services, origin, signal }) => compareSchemas(services, params, origin, signal),
  // A refusal becomes a rejection, as for every handler.
  'diff.script': (params, { services }) => Promise.resolve().then(() => scriptDiff(services, params)),
  'diff.apply': (params, { services, signal }) => applySchemaDiff(services, params, signal),
});
