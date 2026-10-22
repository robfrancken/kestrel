import { CODE_MARKDOWN_MAX_BYTES } from '@suite/contracts';

import { writeChosenFile } from '#core/util/chosen-file';

// code.exportMarkdown (query-lens design §6.3, §6.5): the renderer builds the document; the core writes it to the
// path the user picked in the save dialog (its real path, as the handler's grant check resolved it). Only absolute .md
// paths of at most CODE_MARKDOWN_MAX_BYTES, into a folder that exists, atomically. It never creates folders, never
// follows a link there and never logs the content.

export function exportMarkdown(file: string, markdown: string): Promise<void> {
  return writeChosenFile(file, markdown, {
    extensions: ['.md'],
    maxBytes: CODE_MARKDOWN_MAX_BYTES,
    what: 'the Markdown',
  });
}
