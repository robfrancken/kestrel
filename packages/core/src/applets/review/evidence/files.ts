import { constants } from 'node:fs';
import { chmod, mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';

import { EVIDENCE_MAX_BYTES, suiteError, type EvidenceMime, type ReviewEvidence } from '@suite/contracts';

import { sha256 } from '#core/files/hash-cache';
import type { Logger } from '#core/services';
import type { ReviewEvidenceRow } from '#core/store/types';
import { errnoCode, unreadable } from '#core/themes/util';

// Review Phase 2 plan §3.4 item 6: screenshots are stored flat as <dataDir>/review/evidence/<id>.<ext>, in a folder
// only the user can open (0700). The id is a uuid the core made and the extension comes from the detected type, so no
// part of a name comes from the tester or from GitHub. Every id read back (from a request, a row or the folder) is
// checked for that shape before it names a path (#296's review): anything else names no file.

export const EVIDENCE_EXTENSIONS: Record<EvidenceMime, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NAME = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(png|jpg|webp)(\.part)?$/;

export const isEvidenceId = (id: string): boolean => UUID.test(id);

/** `<id>.<ext>`, or null when the id isn't a uuid or the type isn't one kept: then no file can be its. */
export function evidenceName(row: Pick<ReviewEvidence, 'id' | 'mime'>): string | null {
  const ext = Object.hasOwn(EVIDENCE_EXTENSIONS, row.mime) ? EVIDENCE_EXTENSIONS[row.mime] : undefined;
  return isEvidenceId(row.id) && ext !== undefined ? `${row.id}.${ext}` : null;
}

/** A name in the evidence folder: a stored file, a `.part` an interrupted write left, or null for any other. */
export function parseEvidenceName(name: string): { id: string; part: boolean } | null {
  const match = NAME.exec(name);
  return match ? { id: match[1]!, part: match[3] !== undefined } : null;
}

/**
 * Writes `<id>.<ext>.part` (never over an existing file), then renames it into place. IO_ERROR names the error code,
 * never the path.
 */
export async function writeEvidenceFile(
  dir: string,
  row: ReviewEvidenceRow,
  bytes: Uint8Array,
): Promise<void> {
  const name = evidenceName(row);
  if (name === null) throw suiteError('INTERNAL', 'A screenshot needs a uuid and a kept type');
  const file = path.join(dir, name);
  const part = `${file}.part`;
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    // Also when the folder was there already: its mode may have been changed.
    await chmod(dir, 0o700);
    const handle = await open(part, 'wx', 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(part, file);
  } catch (error) {
    await rm(part, { force: true });
    const code = errnoCode(error) ?? 'error';
    throw suiteError('IO_ERROR', `The screenshot could not be stored (${code})`, { data: { code } });
  }
}

/** The stored bytes, or null when the file is gone, isn't a regular file, or no longer holds what was stored. */
export async function readEvidenceFile(dir: string, row: ReviewEvidenceRow): Promise<Uint8Array | null> {
  const name = evidenceName(row);
  if (name === null) return null;
  let handle;
  try {
    // Without blocking (a FIFO would wait for a writer), and never through a link.
    handle = await open(
      path.join(dir, name),
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0),
    );
  } catch (error) {
    if (errnoCode(error) === 'ENOENT' || errnoCode(error) === 'ELOOP') return null;
    throw unreadable(error);
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size !== row.bytes || info.size > EVIDENCE_MAX_BYTES) return null;
    const bytes = new Uint8Array(await handle.readFile());
    return sha256(bytes) === row.sha256 ? bytes : null;
  } finally {
    await handle.close();
  }
}

/** The regular files' names in the folder; null when there is no folder. */
export async function evidenceFolder(dir: string): Promise<string[] | null> {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return null;
    throw error;
  }
}

/** Deletes these files of the folder; a failure is logged with its code only, and the sweep tries again later. */
export async function removeEvidenceFiles(
  dir: string,
  names: readonly string[],
  logger: Logger,
): Promise<void> {
  for (const name of names) {
    if (parseEvidenceName(name) === null) continue;
    try {
      await rm(path.join(dir, name), { force: true });
    } catch (error) {
      logger.warn('Deleting a screenshot failed', { code: errnoCode(error) });
    }
  }
}

/** Deletes the files of these rows, which are gone already. */
export const removeRowFiles = (
  deps: { evidenceDir: string; logger: Logger },
  rows: readonly ReviewEvidenceRow[],
): Promise<void> =>
  removeEvidenceFiles(
    deps.evidenceDir,
    rows.map(evidenceName).filter((name) => name !== null),
    deps.logger,
  );
