import { runtimeInternals } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';

// timeline.* (suite principles §6), onto the timeline service.
export default defineHandlers({
  'timeline.list': ({ projectId, filter, cursor, limit }, { services }) =>
    runtimeInternals(services).timeline.list(projectId, filter, cursor, limit),
  'timeline.export': ({ projectId, format, filePath, filter }, { services }) =>
    runtimeInternals(services).timeline.export(projectId, format, filePath, filter),
});
