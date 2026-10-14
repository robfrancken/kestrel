import { defineMockHandlers } from '../runtime/define';
import { exportTimeline, listTimeline } from '../runtime/timeline';

// timeline.* (suite principles §6).
export default defineMockHandlers({
  'timeline.list': ({ projectId, filter, cursor, limit }, { mock }) =>
    listTimeline(mock, projectId, filter, cursor, limit),
  'timeline.export': ({ projectId, format, filePath, filter }, { mock }) =>
    exportTimeline(mock, projectId, format, filePath, filter),
});
