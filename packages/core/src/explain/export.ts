import { EXPLAIN_EXPORT_MAX_BYTES, type ExplainExportFormat } from '@suite/contracts';

import { writeChosenFile } from '#core/util/chosen-file';

// explain.export (WP 5.9 plan §2.6, Task E3): the renderer builds the JSON, SVG or PNG; the core writes it to the path
// the user picked in main's save dialog, as the handler's grant check resolved it. The params schema has already
// checked the extension, the size and that a PNG is base64; the write checks the file it gets again.

export function exportPlan(file: string, format: ExplainExportFormat, data: string): Promise<void> {
  return writeChosenFile(file, format === 'png' ? Buffer.from(data, 'base64') : data, {
    extensions: [`.${format}`],
    maxBytes: EXPLAIN_EXPORT_MAX_BYTES,
    what: 'the plan',
  });
}
