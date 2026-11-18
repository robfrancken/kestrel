import { chosenFileExportSchema } from './paths';

// WP 5.8 (ER diagrams). The renderer draws the diagram and builds each export from it; `diagram.export` hands the
// result to the core, which writes it to the file the user chose in main's save dialog. The whole schema comes from
// `schema.tables` (structure.ts).

/** What `diagram.export` writes: the diagram as SVG or PNG, or as Mermaid text (`.mmd`). */
export const DIAGRAM_EXPORT_FORMATS = ['svg', 'png', 'mmd'] as const;
export type DiagramExportFormat = (typeof DIAGRAM_EXPORT_FORMATS)[number];
/**
 * `diagram.export`'s `data` in UTF-8. A PNG's is its base64, so the image itself is at most 9 MiB. Either way the
 * request stays under one message's 16 MB (spec 02 §4.5).
 */
export const DIAGRAM_EXPORT_MAX_BYTES = 12 * 1024 * 1024;

/**
 * `diagram.export`'s params. `path` is one the user chose in main's save dialog, and its extension names `format`;
 * a PNG's `data` is base64. The file holds schema names only: no rows, and nothing about the connection.
 */
export interface DiagramExport {
  path: string;
  format: DiagramExportFormat;
  data: string;
}

export const DiagramExportSchema = chosenFileExportSchema(
  DIAGRAM_EXPORT_FORMATS,
  DIAGRAM_EXPORT_MAX_BYTES,
  'An exported diagram',
);
