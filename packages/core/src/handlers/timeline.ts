import { pathGrantsOf } from '../files';
import { runtimeInternals } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';

// timeline.* (suite principles §6), onto the timeline service. Export writes only the save dialog's path (ROB-99).
export default defineHandlers({
  'timeline.list': ({ projectId, filter, cursor, limit }, { services }) =>
    runtimeInternals(services).timeline.list(projectId, filter, cursor, limit),
  'timeline.export': async ({ projectId, format, filePath, filter }, { services }) => {
    const target = await pathGrantsOf(services).require(filePath, 'write');
    return runtimeInternals(services).timeline.export(projectId, format, target, filter);
  },
});
