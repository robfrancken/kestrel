import { defineMockHandlers } from '#mock-core/runtime/define';
import { projectRecord } from '#mock-core/runtime/projects';
import { codeFolder, configuredPhp } from '../runs';

// code.detect and code.classNames (run-code design §5, §10), from the fake folders.

export default defineMockHandlers({
  'code.detect': ({ projectId, path }, { mock }) => {
    const php = configuredPhp(mock);
    const root = projectId === undefined ? path : projectRecord(mock, projectId).rootPath;
    const folder = root === undefined ? null : codeFolder(root);
    return { php, laravel: folder?.laravel ?? false, dockerServices: [...(folder?.dockerServices ?? [])] };
  },
  'code.classNames': ({ projectId }, { mock }) => [
    ...codeFolder(projectRecord(mock, projectId).rootPath).classNames,
  ],
});
