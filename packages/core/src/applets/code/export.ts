import { stat } from 'node:fs/promises';
import path from 'node:path';

import { CodeMarkdownPathSchema, CodeMarkdownTextSchema, suiteError } from '@suite/contracts';

import { writeAtomically } from '#core/util/atomic-write';

// code.exportMarkdown (query-lens design §6.3, §6.5): the renderer builds the document; the core writes it to the
// path the user picked in the save dialog. Only absolute .md paths of at most CODE_MARKDOWN_MAX_BYTES, into a folder
// that exists, atomically. It never creates folders and never logs the content.

/**
 * Two separators first: on Windows a network or device path (`\\host\share`, `//host/share`, `\\?\…`), which would
 * open an SMB connection to any host, past the egress ledger.
 */
const NETWORK_PATH = /^[\\/]{2}/;

async function kind(target: string): Promise<'file' | 'folder' | null> {
  try {
    return (await stat(target)).isDirectory() ? 'folder' : 'file';
  } catch {
    return null;
  }
}

export async function exportMarkdown(file: string, markdown: string): Promise<void> {
  if (NETWORK_PATH.test(file))
    throw suiteError('INVALID_INPUT', 'Save the Markdown to a folder on this computer, not a network path');
  // Again here: the contract's path check accepts any platform's absolute paths.
  const where = CodeMarkdownPathSchema.safeParse(file);
  if (!where.success || !path.isAbsolute(file))
    throw suiteError('INVALID_INPUT', 'Save the Markdown to an absolute path ending in .md');
  const text = CodeMarkdownTextSchema.safeParse(markdown);
  if (!text.success)
    throw suiteError('INVALID_INPUT', text.error.issues[0]?.message ?? 'The Markdown is too large');
  if ((await kind(file)) === 'folder') throw suiteError('INVALID_INPUT', 'That path is a folder');
  if ((await kind(path.dirname(file))) !== 'folder')
    throw suiteError('IO_ERROR', 'The Markdown file could not be written. Choose a folder that exists.');
  // A path the user picked: a link there stays a link.
  await writeAtomically(file, markdown, { what: 'The Markdown file', followLinks: true });
}
