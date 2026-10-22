import { chartData } from '../runtime/charts';
import { defineMockHandlers } from '../runtime/define';

// chart.* (WP 5.15, charts from results): chart.data reduces a result with the core's rules (runtime/charts.ts), and
// chart.export writes into the mock's pretend file system, as diagram.export does. The params schema already refused
// relative paths, an extension that isn't the format's, oversized data and a PNG that isn't base64; the mock has no save
// dialog, so every absolute path counts as chosen.
export default defineMockHandlers({
  'chart.data': ({ resultId, chart }, { mock, signal }) => chartData(mock, resultId, chart, signal),
  'chart.export': ({ path, data }, { mock }) => {
    mock.files.set(path, data);
  },
});
