import { DIAGRAM_EXPORT_MAX_BYTES } from '@suite/contracts';

import { pathGrantsOf } from '../files';
import { defineHandlers } from '../server/handlers';
import { writeChosenFile } from '../util/chosen-file';

// diagram.* (WP 5.8 plan §2.8): diagram.export writes the ER diagram the renderer built (SVG, PNG or Mermaid text) to
// the path the user picked in main's save dialog: the grant check resolves it, and writeChosenFile writes only an
// absolute local path with the format's extension, within DIAGRAM_EXPORT_MAX_BYTES, atomically. The params schema has
// already checked the extension, the size and that a PNG is base64. Nothing here logs the content.

export default defineHandlers({
  'diagram.export': async ({ path, format, data }, { services }) =>
    writeChosenFile(
      await pathGrantsOf(services).require(path, 'write'),
      format === 'png' ? Buffer.from(data, 'base64') : data,
      { extensions: [`.${format}`], maxBytes: DIAGRAM_EXPORT_MAX_BYTES, what: 'the diagram' },
    ),
});
