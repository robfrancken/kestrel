import { stat } from 'node:fs/promises';
import path from 'node:path';

import {
  SQL_FILE_MAX_BYTES,
  type SqlFileEncoding,
  type SqlFileEol,
  type SqlFileExpect,
  type SqlFileWriteResult,
} from '@suite/contracts';

import type { CorePaths, Logger } from '../services';
import { writeAtomically } from '../util/atomic-write';
import { encode } from './encoding';
import { fileError, invalidFile, MAX_MB } from './errors';
import { resolveChosenFile, type SqlFileGrants } from './grants';
import { sha256, type HashCache } from './hash-cache';
import { realPathOf } from './paths';
import { currentVersion, versionFrom } from './version';

// Database 1.x §6.3: a save never replaces a version the tab didn't read (`expect`), and is atomic: the old file or
// the new one, never half of each.

export interface SqlFileWrite {
  path: string;
  text: string;
  encoding: SqlFileEncoding;
  eol: SqlFileEol;
  expect: SqlFileExpect;
}

export async function writeSqlFile(
  params: SqlFileWrite,
  deps: { paths: CorePaths; hashes: HashCache; grants: SqlFileGrants; logger: Logger },
): Promise<SqlFileWriteResult> {
  const { path: file, real } = await resolveChosenFile(params.path, deps);
  const name = path.basename(file);
  // A file no tab could open again isn't written.
  const { bytes } = encode(params.text, params.encoding, params.eol);
  if (bytes.length > SQL_FILE_MAX_BYTES) throw invalidFile('tooLarge', `${name} would be over ${MAX_MB} MB`);
  const current = await currentVersion(real, deps.hashes);
  const { expect } = params;
  if (expect === 'new' && current !== null) return { status: 'exists', current };
  if (typeof expect === 'object' && current?.hash !== expect.hash) return { status: 'changed', current };

  try {
    // The folder was checked above; a folder swapped for a link since would take the rename elsewhere (ROB-90). It
    // may be on a share the file's grant is on.
    const folder = path.dirname(real);
    const remote = deps.grants.remoteAllowedFor(params.path);
    await writeAtomically(real, bytes, {
      what: name,
      async beforeRename() {
        if ((await realPathOf(folder, remote)) !== folder)
          throw invalidFile('notChosen', `${name} could not be written: its folder changed`);
      },
    });
  } catch (error) {
    deps.hashes.forget(real);
    deps.logger.warn('A SQL file could not be written', {
      path: file,
      code: (error as { data?: { code?: string } }).data?.code,
    });
    throw error;
  }
  deps.logger.info('SQL file written', { path: file, encoding: params.encoding, size: bytes.length });
  const info = await stat(real).catch((error: unknown) => {
    throw fileError(error, file, 'read');
  });
  const hash = sha256(bytes);
  deps.hashes.remember(real, info, hash);
  return { status: 'written', ...versionFrom(info, hash) };
}
