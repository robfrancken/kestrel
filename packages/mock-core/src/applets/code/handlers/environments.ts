import { defineMockHandlers } from '#mock-core/runtime/define';
import { environmentInfos, saveEnvironment } from '../environments';

// code.environments.* (run-code design §3.3, §10): the `code` section of the Project's fake project file.

export default defineMockHandlers({
  'code.environments.list': ({ projectId }, { mock }) => environmentInfos(mock, projectId),
  'code.environments.save': ({ projectId, environmentKey, settings }, { mock }) =>
    saveEnvironment(mock, projectId, environmentKey, settings),
});
