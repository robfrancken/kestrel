import { CHART_EXPORT_MAX_BYTES } from '@suite/contracts';

import { chartData } from '../charts/reduce';
import { pathGrantsOf } from '../files';
import { defineHandlers } from '../server/handlers';
import { writeChosenExport } from '../util/chosen-file';

// chart.* (WP 5.15 plan §2.3, §2.8): chart.data reduces a complete result (or its sorted or filtered view) to the
// points its chart draws (charts/reduce.ts), so rows never cross to the renderer; chart.export writes the chart the
// renderer drew (SVG or PNG) only to the path the user picked in main's save dialog, through writeChosenExport. The
// params schema has already checked the extension, the size and that a PNG is base64. Nothing here logs the content.

export default defineHandlers({
  'chart.data': ({ resultId, chart }, { services, signal }) => chartData(services.results, resultId, chart, signal),
  'chart.export': async ({ path, format, data }, { services }) =>
    writeChosenExport(await pathGrantsOf(services).require(path, 'write'), format, data, {
      maxBytes: CHART_EXPORT_MAX_BYTES,
      what: 'the chart',
    }),
});
