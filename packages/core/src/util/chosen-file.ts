import { stat } from 'node:fs/promises';
import path from 'node:path';

import { LocalAbsolutePathSchema, suiteError } from '@suite/contracts';

import { writeAtomically } from './atomic-write';

// Writing a file to the path the user picked in main's save dialog (WP 5.9 plan, Task E3): code.exportMarkdown,
// explain.export, diagram.export and chart.export. The handler's grant check has already resolved the path. Only absolute local paths with one of the
// caller's extensions, within its size, into a folder that exists, atomically. It never creates folders, never
// follows a link there and never logs the content.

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

export interface ChosenFileOptions {
  /** With the dot, lower-case: `['.md']`. */
  extensions: readonly string[];
  maxBytes: number;
  /** What the file holds, for messages: `the Markdown`. */
  what: string;
}

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export async function writeChosenFile(
  file: string,
  content: string | Uint8Array,
  { extensions, maxBytes, what }: ChosenFileOptions,
): Promise<void> {
  if (NETWORK_PATH.test(file))
    throw suiteError('INVALID_INPUT', `Save ${what} to a folder on this computer, not a network path`);
  // Again here: the contract's path check accepts any platform's absolute paths.
  if (
    !LocalAbsolutePathSchema.safeParse(file).success ||
    !path.isAbsolute(file) ||
    !extensions.includes(path.extname(file).toLowerCase())
  )
    throw suiteError(
      'INVALID_INPUT',
      `Save ${what} to an absolute path ending in ${extensions.join(' or ')}`,
    );
  const size = typeof content === 'string' ? Buffer.byteLength(content, 'utf8') : content.byteLength;
  if (size > maxBytes)
    throw suiteError('INVALID_INPUT', `${capitalized(what)} is larger than ${maxBytes} bytes`);
  if ((await kind(file)) === 'folder') throw suiteError('INVALID_INPUT', 'That path is a folder');
  if ((await kind(path.dirname(file))) !== 'folder')
    throw suiteError(
      'IO_ERROR',
      `${capitalized(what)} file could not be written. Choose a folder that exists.`,
    );
  // The checked real path itself: a link put there since is replaced, never written through.
  await writeAtomically(file, content, { what: `${capitalized(what)} file` });
}

/**
 * A chosen-file export (explain.export, diagram.export, chart.export): the file the renderer built, in `format`, written
 * with writeChosenFile to a path ending in `.<format>`. A PNG arrives as base64 and is written as its bytes; every
 * other format is text.
 */
export function writeChosenExport(
  file: string,
  format: string,
  data: string,
  { maxBytes, what }: Pick<ChosenFileOptions, 'maxBytes' | 'what'>,
): Promise<void> {
  return writeChosenFile(file, format === 'png' ? Buffer.from(data, 'base64') : data, {
    extensions: [`.${format}`],
    maxBytes,
    what,
  });
}
