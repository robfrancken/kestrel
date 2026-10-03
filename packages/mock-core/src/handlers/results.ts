import { textOf } from '../fixtures/engines';
import { defineMockHandlers } from '../runtime/define';

export default defineMockHandlers({
  'results.info': ({ resultId }, { mock }) => mock.results.info(resultId),
  'results.rows': ({ resultId, offset, limit }, { mock }) => ({
    offset,
    rows: mock.results.rows(resultId, offset, limit),
  }),
  'results.cell': ({ resultId, row, column }, { mock }) => ({
    value: mock.results.cell(resultId, row, column),
  }),
  'results.view': ({ resultId, sort, filterText }, { mock }) => mock.results.view(resultId, sort, filterText),
  'results.copy': ({ resultId, ranges, format, includeHeaders, tableName }, { mock }) => ({
    text: mock.results.copy(resultId, ranges, format, includeHeaders, tableName),
  }),
  // The browser has no file system: the mock keeps the file in memory.
  'results.saveCell': ({ resultId, row, column, filePath }, { mock }) => {
    mock.files.set(filePath, textOf(mock.results.cell(resultId, row, column)));
  },
  'results.close': ({ resultIds }, { mock }) => mock.results.close(resultIds),
});
