import {
  parseSnippetFile,
  serializeSnippetFile,
  SNIPPET_FILE_MAX_BYTES,
  suiteError,
  type SnippetFileEntry,
  type SnippetFileRead,
} from '@suite/contracts';

import { pathGrantsOf } from '#core/files';
import type { CoreServices } from '#core/services';
import { errnoCode, readRegularFile, unreadable } from '#core/themes/util';
import { writeChosenFile } from '#core/util/chosen-file';

// snippets.readFile and .writeFile (WP 5.13 PR 7): snippet files at a path the user chose in main's open or save dialog
// (`grant: true`), never anywhere else. A file is untrusted text: it is read only as a regular file of at most
// SNIPPET_FILE_MAX_BYTES, every entry passes the contract's schema or is skipped and counted, and nothing in it runs.
// Messages name the reason, never the file's contents.

const notASnippetFile = () =>
  suiteError('INVALID_INPUT', 'The file is not a regular file', { data: { reason: 'invalidFile' } });

export async function readSnippetFile(services: CoreServices, file: string): Promise<SnippetFileRead> {
  const real = await pathGrantsOf(services).require(file, 'read');
  let contents: Awaited<ReturnType<typeof readRegularFile>>;
  try {
    contents = await readRegularFile(real, SNIPPET_FILE_MAX_BYTES);
  } catch (error) {
    if (errnoCode(error) === 'EISDIR') throw notASnippetFile();
    throw unreadable(error);
  }
  if (!contents.ok)
    throw contents.reason === 'tooLarge'
      ? suiteError('INVALID_INPUT', 'The snippet file is larger than 8 MB', { data: { reason: 'tooLarge' } })
      : notASnippetFile();
  return parseSnippetFile(contents.text);
}

export async function writeSnippetFile(
  services: CoreServices,
  file: string,
  snippets: readonly SnippetFileEntry[],
): Promise<void> {
  const real = await pathGrantsOf(services).require(file, 'write');
  await writeChosenFile(real, serializeSnippetFile(snippets), {
    extensions: ['.json'],
    maxBytes: SNIPPET_FILE_MAX_BYTES,
    what: 'the snippets',
  });
}
