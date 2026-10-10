import { runtimeInternals } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';

// edits.* (spec 02 §5.13): the preview shows the exact statements; commit runs exactly those, in one transaction.
export default defineHandlers({
  'edits.preview': ({ ref, changes }, { services }) => runtimeInternals(services).edits.preview(ref, changes),

  'edits.commit': ({ ref, changes, confirmationToken }, { services }) =>
    runtimeInternals(services).edits.commit(ref, changes, confirmationToken),
});
