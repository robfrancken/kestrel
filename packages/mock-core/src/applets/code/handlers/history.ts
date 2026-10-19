import { defineMockHandlers } from '#mock-core/runtime/define';
import { clearHistory, exportMarkdown, getHistory, listHistory, removeHistory } from '../history';

// code.history.* and code.exportMarkdown (query-lens design §6.1, §6.3): each scratchpad's runs, in memory.

export default defineMockHandlers({
  'code.history.list': ({ scratchpad, before, limit }, { mock }) =>
    listHistory(mock, scratchpad, before, limit),
  'code.history.get': ({ runId }, { mock }) => getHistory(mock, runId),
  'code.history.remove': ({ runId }, { mock }) => removeHistory(mock, runId),
  'code.history.clear': ({ scratchpad }, { mock }) => clearHistory(mock, scratchpad),
  'code.exportMarkdown': ({ path, markdown }, { mock }) => exportMarkdown(mock, path, markdown),
});
